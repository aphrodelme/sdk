import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { RECEIPT_DOMAIN, RECEIPT_TYPES, receiptOf, receiptSigner, verifyAlertSignature, type SignedReceipt } from "../src";

const signer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

async function signed(): Promise<SignedReceipt> {
  const payload = { version: 1, network: "eip155:4663", resourceUrl: "https://api.example.com/forecast", payer: "0x0a79949a9d785e77d8dfe287a843adca2e7cb98a", issuedAt: 1765700000, transaction: `0x${"ab".repeat(32)}` };
  const signature = await signer.signTypedData({ domain: RECEIPT_DOMAIN, types: RECEIPT_TYPES, primaryType: "Receipt", message: { ...payload, version: 1n, issuedAt: BigInt(payload.issuedAt) } });
  return { format: "eip712", payload, signature };
}

async function hmac(secret: string, msg: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg))), (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("receipts", () => {
  it("recovers the signer and reads a receipt off a settlement", async () => {
    const r = await signed();
    expect(await receiptSigner(r)).toBe(signer.address);
    expect(receiptOf({ extensions: { "offer-receipt": { info: { receipt: r } } } })).toEqual(r);
    expect(receiptOf({})).toBeNull();
  });
  it("a changed payload recovers someone else", async () => {
    const r = await signed();
    expect(await receiptSigner({ ...r, payload: { ...r.payload, resourceUrl: "https://other.example" } })).not.toBe(signer.address);
  });
});

describe("alert webhooks", () => {
  const secret = "whsec_test";
  const body = '{"id":"a1","type":"test"}';
  it("accepts a fresh signature and refuses a stale or changed one", async () => {
    const t = 1765700000;
    const header = `t=${t},v1=${await hmac(secret, `${t}.${body}`)}`;
    expect(await verifyAlertSignature(secret, header, body, { now: t + 10 })).toBe(true);
    expect(await verifyAlertSignature(secret, header, body, { now: t + 301 })).toBe(false);
    expect(await verifyAlertSignature(secret, header, body + " ", { now: t })).toBe(false);
    expect(await verifyAlertSignature("other", header, body, { now: t })).toBe(false);
    expect(await verifyAlertSignature(secret, null, body)).toBe(false);
  });
});
