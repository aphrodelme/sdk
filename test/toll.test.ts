import { describe, expect, it } from "vitest";
import { decodeHeader, encodeHeader, TOLL_PROBE_AGENT, type PaymentRequired } from "../src/shared";
import { crawlerToll, isAiCrawler, tollConfigFromEnv, tollCovers, usdgUnits, TOLL_PROBE_AGENT_UA } from "../src/toll";

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const MERCHANT = "0x1111111111111111111111111111111111111111";
const SPLITTER = "0x2222222222222222222222222222222222222222";
const API = "https://api.test";
const GPT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)";
const HUMAN = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15";

/** A fake facilitator; `verify` and `settle` answers can be swapped per test, and every call is recorded. */
function facilitator(over: { verify?: unknown; settle?: unknown; supportedFails?: boolean } = {}) {
  const calls: string[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === "/v1/x402/supported") {
      if (over.supportedFails) return new Response("down", { status: 503 });
      return Response.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:4663", asset: USDG, extra: { assetTransferMethod: "eip3009", name: "Global Dollar", version: "1" } }] });
    }
    if (path === `/v1/merchants/${MERCHANT}`) return Response.json({ merchant: MERCHANT, splitter: SPLITTER });
    if (path === "/v1/x402/verify") {
      const body = JSON.parse(String(init?.body));
      expect(body.paymentRequirements).toMatchObject({ scheme: "exact", amount: "10000", payTo: SPLITTER, asset: USDG });
      return Response.json(over.verify ?? { isValid: true, payer: "0x3333333333333333333333333333333333333333" });
    }
    if (path === "/v1/x402/settle") return Response.json(over.settle ?? { success: true, transaction: "0xabc", network: "eip155:4663", payer: "0x3333333333333333333333333333333333333333" });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

const origin = (status = 200) => {
  const seen: Request[] = [];
  const fn = async (r: Request) => {
    seen.push(r);
    return new Response(`<html>page ${new URL(r.url).pathname}</html>`, { status, headers: { "content-type": "text/html" } });
  };
  return { fn, seen };
};

const req = (path: string, ua: string, payment?: string) =>
  new Request(`https://site.example${path}`, { headers: { "user-agent": ua, ...(payment ? { "PAYMENT-SIGNATURE": payment } : {}) } });

describe("toll settings", () => {
  it("reads USDG prices to atomic units and refuses anything else", () => {
    expect(usdgUnits("0.01")).toBe(10_000n);
    expect(usdgUnits("1")).toBe(1_000_000n);
    expect(usdgUnits("2.5")).toBe(2_500_000n);
    for (const bad of ["0", "0.0000001", "-1", "abc", "1e3", ""]) expect(() => usdgUnits(bad), bad).toThrow();
  });
  it("knows AI crawlers by user agent, with extra and free tokens", () => {
    expect(isAiCrawler(req("/", GPT))).toBe(true);
    expect(isAiCrawler(req("/", HUMAN))).toBe(false);
    expect(isAiCrawler(req("/", TOLL_PROBE_AGENT))).toBe(true);
    expect(isAiCrawler(req("/", GPT), { free: ["GPTBot"] })).toBe(false);
    expect(isAiCrawler(req("/", "ExampleBot/1.0"), { bots: ["examplebot"] })).toBe(true);
  });
  it("covers paths by include and exclude prefixes", () => {
    expect(tollCovers("/blog/a", {})).toBe(true);
    expect(tollCovers("/robots.txt", { exclude: ["/robots.txt"] })).toBe(false);
    expect(tollCovers("/docs/x", { include: ["/blog"] })).toBe(false);
    expect(tollCovers("/blog/x", { include: ["/blog"], exclude: ["/blog/free"] })).toBe(true);
  });
  it("reads the Worker's vars", () => {
    expect(tollConfigFromEnv({ APHRODEL_MERCHANT: MERCHANT, APHRODEL_TOLL_PRICE: "0.05", APHRODEL_TOLL_EXCLUDE: "/robots.txt, /sitemap.xml" })).toMatchObject({
      merchant: MERCHANT,
      price: "0.05",
      exclude: ["/robots.txt", "/sitemap.xml"],
    });
  });
  it("keeps the probe user agent in step between the SDK and the server", () => {
    expect(TOLL_PROBE_AGENT_UA).toBe(TOLL_PROBE_AGENT);
  });
});

describe("crawler toll handler", () => {
  const cfg = { merchant: MERCHANT, price: "0.01", facilitator: API };

  it("serves people without asking anything", async () => {
    const fac = facilitator();
    const o = origin();
    const r = await crawlerToll(cfg, o.fn, { fetch: fac.f })(req("/a", HUMAN));
    expect(r.status).toBe(200);
    expect(fac.calls).toEqual([]);
  });

  it("answers a crawler with an x402 402 that names the merchant's payment address", async () => {
    const fac = facilitator();
    const o = origin();
    const r = await crawlerToll(cfg, o.fn, { fetch: fac.f })(req("/a", GPT));
    expect(r.status).toBe(402);
    const required = decodeHeader<PaymentRequired>(r.headers.get("PAYMENT-REQUIRED")!);
    expect(required.x402Version).toBe(2);
    expect(required.resource.url).toBe("https://site.example/a");
    expect(required.accepts[0]).toMatchObject({ scheme: "exact", network: "eip155:4663", asset: USDG, payTo: SPLITTER, amount: "10000", extra: { name: "Global Dollar", version: "1" } });
    expect(o.seen).toHaveLength(0);
  });

  it("verifies, serves, settles and returns the settlement header to a paying crawler", async () => {
    const fac = facilitator();
    const o = origin();
    const payment = encodeHeader({ x402Version: 2, accepted: {}, payload: { signature: "0x01" } });
    const r = await crawlerToll(cfg, o.fn, { fetch: fac.f })(req("/a", GPT, payment));
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("page /a");
    expect(decodeHeader<{ success: boolean; transaction: string }>(r.headers.get("PAYMENT-RESPONSE")!)).toMatchObject({ success: true, transaction: "0xabc" });
    expect(fac.calls).toEqual(["/v1/x402/supported", `/v1/merchants/${MERCHANT}`, "/v1/x402/verify", "/v1/x402/settle"]);
    expect(o.seen[0]!.headers.get("PAYMENT-SIGNATURE")).toBeNull(); // the payment never reaches the origin
  });

  it("refuses a payment the facilitator does not verify, without touching the origin", async () => {
    const fac = facilitator({ verify: { isValid: false, invalidReason: "insufficient_funds" } });
    const o = origin();
    const r = await crawlerToll(cfg, o.fn, { fetch: fac.f })(req("/a", GPT, encodeHeader({ x402Version: 2 })));
    expect(r.status).toBe(402);
    expect((await r.json()).error).toBe("insufficient_funds");
    expect(o.seen).toHaveLength(0);
  });

  it("does not charge for an error page", async () => {
    const fac = facilitator();
    const r = await crawlerToll(cfg, origin(404).fn, { fetch: fac.f })(req("/missing", GPT, encodeHeader({ x402Version: 2 })));
    expect(r.status).toBe(404);
    expect(fac.calls).not.toContain("/v1/x402/settle");
  });

  it("withholds the page when settlement fails", async () => {
    const fac = facilitator({ settle: { success: false, errorReason: "rate_limited" } });
    const r = await crawlerToll(cfg, origin().fn, { fetch: fac.f })(req("/a", GPT, encodeHeader({ x402Version: 2 })));
    expect(r.status).toBe(402);
    expect((await r.json()).error).toBe("rate_limited");
  });

  it("serves the page when the facilitator cannot be read, and asks again on the next request", async () => {
    const fac = facilitator({ supportedFails: true });
    const handle = crawlerToll(cfg, origin().fn, { fetch: fac.f });
    expect((await handle(req("/a", GPT))).status).toBe(200);
    expect((await handle(req("/b", GPT))).status).toBe(200);
    expect(fac.calls.filter((c) => c === "/v1/x402/supported")).toHaveLength(2);
  });

  it("leaves excluded paths alone", async () => {
    const fac = facilitator();
    const r = await crawlerToll({ ...cfg, exclude: ["/robots.txt"] }, origin().fn, { fetch: fac.f })(req("/robots.txt", GPT));
    expect(r.status).toBe(200);
  });

  it("refuses a config without a merchant or payment address", () => {
    expect(() => crawlerToll({ price: "0.01" }, origin().fn)).toThrow(/merchant/);
    expect(() => crawlerToll({ price: "0.01", payTo: "0x12" }, origin().fn)).toThrow(/payTo/);
  });
});
