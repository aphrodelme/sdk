import { ALERT_SIGNATURE_TOLERANCE_S } from "./shared";

/**
 * Checks an Aphrodel alert webhook: `x-aphrodel-signature` is `t=<unix>,v1=<hex>`, the HMAC-SHA256 of `<t>.<raw body>`
 * under the channel's secret (shown once when the channel was made). Pass the raw body exactly as received. Uses Web
 * Crypto, so it runs in Node 18+, Deno, Bun, Workers and browsers.
 */
export async function verifyAlertSignature(secret: string, header: string | null | undefined, rawBody: string, opts: { toleranceS?: number; now?: number } = {}): Promise<boolean> {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=") as [string, string]));
  const ts = Number(parts.t);
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (!Number.isInteger(ts) || Math.abs(now - ts) > (opts.toleranceS ?? ALERT_SIGNATURE_TOLERANCE_S)) return false;
  if (!/^[0-9a-f]{64}$/.test(parts.v1 ?? "")) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${rawBody}`)));
  const want = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= want.charCodeAt(i) ^ parts.v1!.charCodeAt(i);
  return diff === 0;
}
