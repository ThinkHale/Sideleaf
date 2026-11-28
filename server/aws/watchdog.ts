import { loadOrigin, loadSecrets } from './runtime.js';

const INTERVAL_MS = 30000;
const REQUEST_TIMEOUT_MS = 20000;

type Dependencies = {
  fetch?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<unknown>;
  prepare?: () => Promise<unknown>;
};

async function supervise(request: typeof fetch) {
  try {
    const response = await request(`${process.env.APP_ORIGIN}/api/capture/maintenance`, {
      headers: { Authorization: `Bearer ${process.env.CAPTURE_CRON_SECRET}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return response.status;
  } catch {
    return 0;
  }
}

// The scheduler's finest interval is one minute and capture supervision needs
// 30 seconds, so each run makes two calls half a minute apart. A failed call is
// reported, not thrown: the API decides health from its own freshness record,
// and a retried invocation would only bunch the calls together.
export function createWatchdog(dependencies: Dependencies = {}) {
  const request = dependencies.fetch ?? fetch;
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number) => new Promise((resume) => setTimeout(resume, milliseconds)));
  const prepare = dependencies.prepare ?? (() => Promise.all([loadSecrets(), loadOrigin()]));
  let prepared = false;
  return async () => {
    // A warm environment keeps what it read. A rejected secret is read again next minute.
    if (!prepared) await prepare();
    prepared = true;
    if (!process.env.APP_ORIGIN || !process.env.CAPTURE_CRON_SECRET)
      throw new Error('The capture watchdog is missing its origin or secret.');
    const started = Date.now();
    const first = await supervise(request);
    await sleep(Math.max(0, INTERVAL_MS - (Date.now() - started)));
    const second = await supervise(request);
    const statuses = [first, second];
    if (statuses.includes(401)) prepared = false;
    if (statuses.some((status) => status !== 200))
      console.error(`Capture maintenance did not succeed. Statuses: ${statuses.join(', ')}.`);
    return { statuses };
  };
}

export const handler = createWatchdog();
