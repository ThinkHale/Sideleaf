import { timingSafeEqual } from 'node:crypto';
import { unavailable } from '../cloud.js';

export const ORIGIN_SECRET_HEADER = 'x-sideleaf-origin-secret';
export const VIEWER_IP_HEADER = 'x-sideleaf-viewer-ip';

type Fetcher = { fetch(request: Request): Response | Promise<Response> };

function matches(actual: string, expected: string) {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// A function URL is reachable by anyone who learns its address. CloudFront adds
// a secret header to every request it forwards, and nothing else is served.
// Requests that pass are restated the way the application expects them: on the
// public origin, with the viewer address CloudFront observed.
export function behindCloudFront(app: Fetcher, prepare: () => Promise<void>): Fetcher {
  return {
    async fetch(request) {
      // A paused function resumes with its pool's idle timers overdue. Yielding
      // once lets them retire stale connections before this request can borrow one.
      await new Promise((resume) => setTimeout(resume, 0));
      try {
        await prepare();
      } catch {
        return unavailable();
      }
      const expected = process.env.SIDELEAF_ORIGIN_SECRET;
      const origin = process.env.APP_ORIGIN;
      if (!expected || !origin) return unavailable();
      if (!matches(request.headers.get(ORIGIN_SECRET_HEADER) || '', expected))
        return Response.json(
          { error: 'Forbidden' },
          { status: 403, headers: { 'Cache-Control': 'no-store' } },
        );

      const received = new URL(request.url);
      const restated = new Request(new URL(received.pathname + received.search, origin), request);
      const viewer = request.headers.get(VIEWER_IP_HEADER);
      restated.headers.delete(ORIGIN_SECRET_HEADER);
      restated.headers.delete(VIEWER_IP_HEADER);
      // The forwarded chain arrives with whatever the caller chose to prepend.
      // Authentication rate limits key on this header, so it carries one trusted value.
      if (viewer) restated.headers.set('x-forwarded-for', viewer);
      else restated.headers.delete('x-forwarded-for');
      restated.headers.set('x-forwarded-host', new URL(origin).host);
      restated.headers.set('x-forwarded-proto', 'https');
      return app.fetch(restated);
    },
  };
}
