import { streamHandle } from 'hono/aws-lambda';
import type { Hono } from 'hono';
import { createCloudHandler } from '../cloud.js';
import { behindCloudFront } from './edge.js';
import { databasePassword, loadOrigin, loadSecrets } from './runtime.js';

let preparation: Promise<void> | undefined;
// Secrets and the public origin are read once per execution environment. A
// failed read is retried by the next request rather than remembered.
function prepare() {
  if (!preparation) {
    const pending = Promise.all([loadSecrets(), loadOrigin()]).then(() => undefined);
    preparation = pending;
    void pending.catch(() => {
      if (preparation === pending) preparation = undefined;
    });
  }
  return preparation;
}

const cloud = createCloudHandler({ prepare, databasePassword });

// Streaming keeps the live transcript event stream open for the life of the
// invocation instead of buffering it until the function returns.
export const handler = streamHandle(behindCloudFront(cloud, prepare) as unknown as Hono);
