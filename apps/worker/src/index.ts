export interface Env {
  ASSETS: Fetcher;
}

/**
 * Phase 0 Cloudflare Worker entrypoint.
 *
 * Serves the built SPA static assets via Cloudflare Workers Static Assets with
 * `not_found_handling: "single-page-application"` configured in wrangler.jsonc.
 * No signaling, WebSockets, or Durable Objects exist in Phase 0.
 *
 * Note: URL fragments (`#secret`) are never sent to the server by browsers, and
 * this worker must never log query strings or invite parameters.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    headers.set('Referrer-Policy', 'no-referrer');
    headers.set('X-Content-Type-Options', 'nosniff');

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
} satisfies ExportedHandler<Env>;
