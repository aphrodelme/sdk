import { describe, expect, it } from "vitest";
import { createWalletClient, http, recoverTypedDataAddress, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { requestApproval } from "../src/requests";
import { REQUEST_TYPES, requestDomain } from "../src/shared";

const USDG: Address = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

describe("requestApproval", () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const wallet = createWalletClient({ account, transport: http("http://127.0.0.1:1") });

  it("signs the request as the session signer and posts it to /v1/requests", async () => {
    let seen: { url: string; body: Record<string, string> } | undefined;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = { url, body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify({ id: "a1b2", path: "/approve/a1b2", expiresAt: "2026-12-01T00:00:00Z" }), { status: 201 });
    }) as unknown as typeof fetch;

    const out = await requestApproval(wallet, { apiUrl: "https://api.aphrodel.me/", chainId: 4663, fetch: fakeFetch }, { kind: "increase", token: USDG, perTx: 5_000_000n, perDay: 50_000_000n, floatMax: 20_000_000n });

    expect(out).toEqual({ id: "a1b2", path: "/approve/a1b2", expiresAt: "2026-12-01T00:00:00Z" });
    expect(seen!.url).toBe("https://api.aphrodel.me/v1/requests");
    const b = seen!.body;
    expect(b).toMatchObject({ kind: "increase", signer: account.address, token: USDG, perTx: "5000000", perDay: "50000000", floatMax: "20000000", amount: "0" });
    const signer = await recoverTypedDataAddress({
      domain: requestDomain(4663),
      types: REQUEST_TYPES,
      primaryType: "Request",
      message: { kind: b.kind, signer: b.signer as Address, token: b.token as Address, perTx: BigInt(b.perTx), perDay: BigInt(b.perDay), floatMax: BigInt(b.floatMax), amount: BigInt(b.amount), issuedAt: BigInt(b.issuedAt) },
      signature: b.signature as `0x${string}`,
    });
    expect(signer).toBe(account.address);
  });

  it("passes the API's refusal through", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ error: "No active session for this signer." }), { status: 400 })) as unknown as typeof fetch;
    await expect(requestApproval(wallet, { apiUrl: "https://api.aphrodel.me", chainId: 4663, fetch: fakeFetch }, { kind: "resume" })).rejects.toThrow("No active session for this signer.");
  });
});
