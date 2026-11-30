import type { Account, Address, WalletClient } from "viem";
import { REQUEST_TYPES, requestDomain, type RequestKind, type RequestMessage } from "./shared";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;

export interface RequestInput {
  kind: RequestKind;
  /** capped token (increase, topup) */
  token?: Address;
  /** new caps for that token, base units (increase) */
  perTx?: bigint;
  perDay?: bigint;
  floatMax?: bigint;
  /** base units the owner sends into the account (topup) */
  amount?: bigint;
}

/**
 * Asks the agent's owner for more room: the session signer signs the request, the Aphrodel API checks its session, builds
 * the owner's call itself and answers with an approval path (`/approve/<id>` on the Aphrodel site). Nothing moves until
 * the owner signs; a raise still waits the policy's increase delay.
 */
export async function requestApproval(
  wallet: WalletClient & { account: Account },
  opts: { apiUrl: string; chainId: number; fetch?: typeof fetch },
  input: RequestInput,
): Promise<{ id: string; path: string; expiresAt: string }> {
  const message: RequestMessage = {
    kind: input.kind,
    signer: wallet.account.address,
    token: input.token ?? ZERO,
    perTx: input.perTx ?? 0n,
    perDay: input.perDay ?? 0n,
    floatMax: input.floatMax ?? 0n,
    amount: input.amount ?? 0n,
    issuedAt: BigInt(Math.floor(Date.now() / 1000)),
  };
  const signature = await wallet.signTypedData({ account: wallet.account, domain: requestDomain(opts.chainId), types: REQUEST_TYPES, primaryType: "Request", message });
  const body = Object.fromEntries(Object.entries(message).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));
  const r = await (opts.fetch ?? fetch)(`${opts.apiUrl.replace(/\/+$/, "")}/v1/requests`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, signature }),
  });
  const out = (await r.json().catch(() => ({}))) as { id?: string; path?: string; expiresAt?: string; error?: string };
  if (!r.ok || !out.id || !out.path) throw new Error(out.error ?? `Aphrodel API returned HTTP ${r.status}.`);
  return { id: out.id, path: out.path, expiresAt: out.expiresAt ?? "" };
}
