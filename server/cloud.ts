import type { Hono } from 'hono';
import { createApp } from './app.js';
import { configuration } from './config.js';
import { openDatabase } from './database.js';

type Fetcher = Pick<Hono, 'fetch'>;
type CloudOptions = {
  // Runs once per attempt, before any configuration is read. The hosted entry
  // uses it to load secrets and the public origin into the process environment.
  prepare?: () => Promise<void>;
  // Supplies a short-lived database credential for each new connection.
  databasePassword?: () => (() => Promise<string>) | undefined;
};

// Configuration and database errors can contain credentials or connection URLs,
// so callers get the same fixed response whatever went wrong.
export function unavailable() {
  console.error(
    'Sideleaf API initialization failed. Check server configuration and database connectivity.',
  );
  return Response.json(
    { error: 'Sideleaf is temporarily unavailable. Please try again shortly.' },
    { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '30' } },
  );
}

// The hosted request entry. Local development keeps using server/index.ts.
export function createCloudHandler(options: CloudOptions = {}) {
  let initialization: Promise<Fetcher> | undefined;

  async function initialize(): Promise<Fetcher> {
    // Check before configuration() so missing cloud settings never create local files.
    if (process.env.NODE_ENV !== 'production' || !process.env.DATABASE_URL?.trim()) {
      throw new Error('The cloud API requires production configuration.');
    }
    await options.prepare?.();
    const config = await configuration();
    const database = await openDatabase(process.env.DATABASE_URL, undefined, {
      migrate: false,
      password: options.databasePassword?.(),
    });
    try {
      if (!database.pool) throw new Error('The cloud API requires PostgreSQL.');
      // Creating a pool does not connect. Confirm credentials, schema, and read access.
      await database.pool.query('SELECT id FROM auth_user LIMIT 0');
      const app = createApp(database.db, config);
      app.notFound((c) => c.json({ error: 'API route not found.' }, 404));
      return app;
    } catch (error) {
      await database.close().catch(() => undefined);
      throw error;
    }
  }

  function getApp(): Promise<Fetcher> {
    if (!initialization) {
      const pending = initialize();
      initialization = pending;
      // A failed cold start must not poison every later request in this instance.
      void pending.catch(() => {
        if (initialization === pending) initialization = undefined;
      });
    }
    return initialization;
  }

  return {
    async fetch(request: Request): Promise<Response> {
      let app: Fetcher;
      try {
        app = await getApp();
      } catch {
        return unavailable();
      }
      return app.fetch(request);
    },
  };
}
