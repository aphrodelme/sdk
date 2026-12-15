import { crawlerToll, tollConfigFromEnv } from "@aphrodel/sdk/toll";

/**
 * Aphrodel crawler toll, as a Cloudflare Worker on your site's route (for example `example.com/*`). People pass through
 * to your origin untouched; AI crawlers get an x402 402 and pay per page in USDG on Robinhood Chain to your Aphrodel
 * payment address. Settings are the `vars` in wrangler.toml.
 */
type Env = Record<string, string | undefined>;

let handler: ((request: Request) => Promise<Response>) | null = null;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    handler ??= crawlerToll(tollConfigFromEnv(env), (r) => fetch(r));
    return handler(request);
  },
};
