import type { Address, Hex } from "viem";

/**
 * Agent asks, owner approves. An agent's session signer signs a request (EIP-712, below); the API checks the signer's
 * session on chain, builds the calldata itself (only Aphrodel's own calls), stores it for 24 hours under a short id and
 * answers with a link. The owner opens /approve/<id>, sees the change in sentences and a fresh simulation, and signs from
 * the wallet that owns the account. A raise still waits the module's increase delay. No text the agent writes is stored
 * or shown: every request is numbers and addresses only.
 */

export const REQUEST_KINDS = ["increase", "topup", "resume"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export const requestDomain = (chainId: number) => ({ name: "Aphrodel Requests", version: "1", chainId }) as const;

export const REQUEST_TYPES = {
  Request: [
    { name: "kind", type: "string" },
    { name: "signer", type: "address" },
    { name: "token", type: "address" },
    { name: "perTx", type: "uint256" },
    { name: "perDay", type: "uint256" },
    { name: "floatMax", type: "uint256" },
    { name: "amount", type: "uint256" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

/** What the signer signs. Unused numbers are 0; `token` is the zero address for `resume`. */
export interface RequestMessage {
  kind: RequestKind;
  signer: Address;
  token: Address;
  perTx: bigint;
  perDay: bigint;
  floatMax: bigint;
  amount: bigint;
  issuedAt: bigint;
}

/** A signed request is accepted for this long after `issuedAt` (and up to a minute before, for clock drift). */
export const REQUEST_SIGNATURE_WINDOW_S = 300;
/** A stored request can be approved for this long. */
export const REQUEST_TTL_S = 24 * 3600;
/** Open requests per signer at one time. */
export const REQUEST_OPEN_MAX = 5;

/** GET /v1/requests/:id */
export interface ApprovalRequestView {
  id: string;
  kind: RequestKind;
  status: "open" | "expired";
  account: Address;
  agentId: string;
  signer: Address;
  /** the call the owner makes: through the account (module calls) or from the wallet itself (a token transfer) */
  call: { via: "account" | "wallet"; to: Address; data: Hex };
  token: Address | null;
  /** cap values before and after (increase), amount (topup); base units as decimal strings */
  before: { perTx: string; perDay: string; floatMax: string } | null;
  after: { perTx: string; perDay: string; floatMax: string } | null;
  amount: string | null;
  increaseDelay: number;
  createdAt: string;
  expiresAt: string;
}
