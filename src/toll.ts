/**
 * Crawler toll (release "crawler-toll"): a fetch handler that sits in front of any website, lets people through, and
 * answers AI crawlers with an x402 402 that Aphrodel's facilitator settles in USDG to the site owner's Aphrodel payment
 * address. A crawler that pays gets the page; the settlement header comes back with it.
 *
 * Only Web APIs (Request, Response, fetch, btoa): it runs in a Cloudflare Worker, Deno, Bun or Node 18+ unchanged.
 * Import it as `@aphrodel/sdk/toll`; nothing here pulls in viem.
 */

export const TOLL_HEADER_REQUIRED = "PAYMENT-REQUIRED";
export const TOLL_HEADER_SIGNATURE = "PAYMENT-SIGNATURE";
export const TOLL_HEADER_RESPONSE = "PAYMENT-RESPONSE";

/**
 * The user agent Aphrodel's own toll check sends (`GET /v1/toll/probe`); every toll treats it as a crawler. Same value
 * as `TOLL_PROBE_AGENT` in @aphrodel/shared (kept apart so this module stays free of viem; a test holds them equal).
 */
export const TOLL_PROBE_AGENT_UA = "AphrodelTollCheck/1.0 (+https://aphrodel.me/docs#crawler-toll)";

/**
 * User-agent tokens of crawlers that read pages for AI training, answers or search, as their operators publish them.
 * Matched case-insensitively as substrings. Extend with `TollConfig.bots`, exempt with `TollConfig.free`.
 */
export const AI_CRAWLERS: readonly string[] = [
  "GPTBot",
  "ChatGPT-User",
  "OAI-SearchBot",
  "ClaudeBot",
  "Claude-User",
  "Claude-SearchBot",
  "anthropic-ai",
  "claude-web",
  "PerplexityBot",
  "Perplexity-User",
  "CCBot",
  "Bytespider",
  "Amazonbot",
  "meta-externalagent",
  "meta-externalfetcher",
  "FacebookBot",
  "cohere-ai",
  "cohere-training-data-crawler",
  "Diffbot",
  "YouBot",
  "AI2Bot",
  "Ai2Bot-Dolma",
  "MistralAI-User",
  "DuckAssistBot",
  "Timpibot",
  "ImagesiftBot",
  "img2dataset",
  "Webzio-Extended",
  "omgili",
  "PanguBot",
  "Kangaroo Bot",
  "AphrodelTollCheck",
];

export interface TollConfig {
  /** The site owner's wallet. Its Aphrodel payment address is read from the facilitator unless `payTo` is given. */
  merchant?: string;
  /** The Aphrodel payment address (MerchantSplitter) to be paid. */
  payTo?: string;
  /** Price of one page in USDG, as a decimal string ("0.01"). */
  price: string;
  /** Aphrodel's API (default https://api.aphrodel.me). */
  facilitator?: string;
  /** CAIP-2 network (default eip155:4663, Robinhood Chain). */
  network?: string;
  /** Extra crawler tokens to charge, on top of `AI_CRAWLERS`. */
  bots?: string[];
  /** Crawler tokens to let through without a toll. */
  free?: string[];
  /** Path prefixes the toll covers (default: every path). */
  include?: string[];
  /** Path prefixes always served without a toll (checked first). */
  exclude?: string[];
  /** What the 402 tells the crawler it is buying. */
  description?: string;
}

interface Terms {
  network: string;
  asset: string;
  payTo: string;
  amount: string;
  name: string;
  version: string;
}

type Fetch = typeof fetch;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DEFAULT_API = "https://api.aphrodel.me";
const DEFAULT_NETWORK = "eip155:4663";

/** "0.01" USDG to atomic units (6 decimals). Throws on anything that is not a positive amount. */
export function usdgUnits(price: string): bigint {
  const m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(price.trim());
  if (!m) throw new Error(`Toll price "${price}" is not a USDG amount like 0.01`);
  const units = BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
  if (units === 0n) throw new Error("Toll price must be above 0");
  return units;
}

const enc = (value: unknown): string => {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const dec = <T>(value: string): T => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)))) as T;

/** Whether a request comes from an AI crawler: its user agent, or Cloudflare's verified-bot category where present. */
export function isAiCrawler(request: Request, cfg: Pick<TollConfig, "bots" | "free"> = {}): boolean {
  const ua = (request.headers.get("user-agent") ?? "").toLowerCase();
  if (cfg.free?.some((t) => t && ua.includes(t.toLowerCase()))) return false;
  if ([...AI_CRAWLERS, ...(cfg.bots ?? [])].some((t) => t && ua.includes(t.toLowerCase()))) return true;
  const category = (request as Request & { cf?: { verifiedBotCategory?: unknown } }).cf?.verifiedBotCategory;
  return typeof category === "string" && /\bAI\b/i.test(category);
}

/** Whether the toll covers a path: `exclude` first, then `include` (absent means every path). */
export function tollCovers(pathname: string, cfg: Pick<TollConfig, "include" | "exclude">): boolean {
  if (cfg.exclude?.some((p) => pathname.startsWith(p))) return false;
  return !cfg.include?.length || cfg.include.some((p) => pathname.startsWith(p));
}

/** Reads (once per config) the USDG terms and the payment address from the facilitator. */
function termsResolver(cfg: TollConfig, f: Fetch): () => Promise<Terms> {
  let cached: Promise<Terms> | null = null;
  const api = (cfg.facilitator ?? DEFAULT_API).replace(/\/+$/, "");
  const network = cfg.network ?? DEFAULT_NETWORK;
  const amount = usdgUnits(cfg.price).toString();
  if (cfg.payTo !== undefined && !ADDRESS.test(cfg.payTo)) throw new Error("Toll payTo must be a 0x address");
  if (cfg.payTo === undefined && (cfg.merchant === undefined || !ADDRESS.test(cfg.merchant))) throw new Error("Set the toll merchant (your wallet) or payTo (your Aphrodel payment address)");
  const load = async (): Promise<Terms> => {
    const s = (await (await f(`${api}/v1/x402/supported`)).json()) as { kinds?: { network: string; asset: string; extra?: { assetTransferMethod?: string; name?: string; version?: string } }[] };
    const kind = s.kinds?.find((k) => k.network === network && (k.extra?.assetTransferMethod ?? "eip3009") === "eip3009");
    if (!kind?.extra?.name || !kind.extra.version) throw new Error("The facilitator lists no USDG payment on this network");
    let payTo = cfg.payTo;
    if (!payTo) {
      const m = (await (await f(`${api}/v1/merchants/${cfg.merchant}`)).json()) as { splitter?: string };
      if (!m.splitter || !ADDRESS.test(m.splitter)) throw new Error("The facilitator gave no payment address for this merchant");
      payTo = m.splitter;
    }
    return { network, asset: kind.asset, payTo, amount, name: kind.extra.name, version: kind.extra.version };
  };
  return () => {
    cached ??= load().catch((e) => {
      cached = null; // a failed read is tried again on the next request
      throw e;
    });
    return cached;
  };
}

/** A fetch handler for the toll. `origin` serves the real page (in a Worker on a route: `(r) => fetch(r)`). */
export function crawlerToll(cfg: TollConfig, origin: (request: Request) => Promise<Response>, deps: { fetch?: Fetch } = {}) {
  const f = deps.fetch ?? fetch;
  const terms = termsResolver(cfg, f);
  const api = (cfg.facilitator ?? DEFAULT_API).replace(/\/+$/, "");
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const r = await f(`${api}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return (await r.json()) as T;
  };

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const payment = request.headers.get(TOLL_HEADER_SIGNATURE);
    if (request.method === "OPTIONS" || !tollCovers(url.pathname, cfg)) return origin(request);
    if (!payment && !isAiCrawler(request, cfg)) return origin(request);

    let t: Terms;
    try {
      t = await terms();
    } catch {
      // Without terms the toll cannot ask for a payment; the page is served as if there were no toll.
      return origin(request);
    }
    const requirements = {
      scheme: "exact" as const,
      network: t.network,
      amount: t.amount,
      asset: t.asset,
      payTo: t.payTo,
      maxTimeoutSeconds: 300,
      extra: { name: t.name, version: t.version, assetTransferMethod: "eip3009" as const },
    };
    const required = {
      x402Version: 2 as const,
      error: "payment_required",
      resource: { url: url.toString(), description: cfg.description ?? `One page of ${url.host}`, mimeType: "text/html" },
      accepts: [requirements],
    };
    const demand = (error: string) =>
      new Response(JSON.stringify({ ...required, error }), {
        status: 402,
        headers: { "content-type": "application/json", [TOLL_HEADER_REQUIRED]: enc({ ...required, error }), "cache-control": "no-store" },
      });

    if (!payment) return demand("payment_required");
    let paymentPayload: unknown;
    try {
      paymentPayload = dec(payment);
    } catch {
      return demand("invalid_payment");
    }
    const body = { x402Version: 2, paymentPayload, paymentRequirements: requirements };
    const verified = await post<{ isValid?: boolean; invalidReason?: string }>("/v1/x402/verify", body).catch(() => null);
    if (!verified?.isValid) return demand(verified?.invalidReason ?? "verification_failed");

    const headers = new Headers(request.headers);
    headers.delete(TOLL_HEADER_SIGNATURE);
    const page = await origin(new Request(request, { headers }));
    if (page.status >= 400) return page; // an error page is not charged for

    const settled = await post<{ success?: boolean; errorReason?: string }>("/v1/x402/settle", body).catch(() => null);
    if (!settled?.success) return demand(settled?.errorReason ?? "settlement_failed");
    const out = new Response(page.body, page);
    out.headers.set(TOLL_HEADER_RESPONSE, enc(settled));
    out.headers.set("cache-control", "private, no-store");
    return out;
  };
}

/** Settings for the Worker template, from its environment (wrangler `vars`). */
export function tollConfigFromEnv(env: Record<string, string | undefined>): TollConfig {
  const list = (v: string | undefined) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);
  return {
    merchant: env.APHRODEL_MERCHANT || undefined,
    payTo: env.APHRODEL_PAY_TO || undefined,
    price: env.APHRODEL_TOLL_PRICE ?? "0.01",
    facilitator: env.APHRODEL_API_URL || undefined,
    bots: list(env.APHRODEL_TOLL_BOTS),
    free: list(env.APHRODEL_TOLL_FREE),
    include: list(env.APHRODEL_TOLL_INCLUDE),
    exclude: list(env.APHRODEL_TOLL_EXCLUDE),
    description: env.APHRODEL_TOLL_DESCRIPTION || undefined,
  };
}
