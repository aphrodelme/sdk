import { recoverTypedDataAddress, type Address, type Hex } from "viem";

/**
 * Signed receipts: the x402 Offer and Receipt extension (`offer-receipt`), EIP-712 format.
 * After a settlement succeeds, Aphrodel's facilitator signs a receipt with a check signer that `AphrodelAttestor` lists
 * on chain, so anyone can verify who signed it without trusting the API. The receipt carries the settlement
 * transaction, so its amount and payee can be read from the chain. Browser-safe.
 *
 * Spec: x402 `specs/extensions/extension-offer-and-receipt.md` §3 and §5 (domain chainId fixed at 1, types not sent).
 */

export const RECEIPT_EXTENSION = "offer-receipt";

/** §3.2: the receipt domain. `chainId` is 1 for every network by the spec; the payment network is in the payload. */
export const RECEIPT_DOMAIN = { name: "x402 receipt", version: "1", chainId: 1 } as const;

/** §5.3: the canonical receipt types (never sent on the wire). */
export const RECEIPT_TYPES = {
  Receipt: [
    { name: "version", type: "uint256" },
    { name: "network", type: "string" },
    { name: "resourceUrl", type: "string" },
    { name: "payer", type: "string" },
    { name: "issuedAt", type: "uint256" },
    { name: "transaction", type: "string" },
  ],
} as const;

export interface ReceiptPayload {
  version: number;
  network: string;
  resourceUrl: string;
  payer: string;
  issuedAt: number;
  /** "" when absent (§5.3); Aphrodel always fills it. */
  transaction: string;
}

export interface SignedReceipt {
  format: "eip712";
  payload: ReceiptPayload;
  signature: Hex;
}

/** The `extensions` entry a settlement response carries (§5.1). */
export interface ReceiptExtension {
  info: { receipt: SignedReceipt };
}

/** GET /v1/x402/receipts/:tx */
export interface ReceiptResponse {
  receipt: SignedReceipt;
  /** Facts the facilitator recorded for the same settlement, for display; the chain is the source for each. */
  settlement: { asset: Address; amount: string; payTo: Address; payer: Address; transaction: Hex; settledAt: string };
}

/** Reads a receipt out of a settlement response (or its PAYMENT-RESPONSE header, decoded). */
export function receiptOf(settlement: { extensions?: Record<string, unknown> } | null | undefined): SignedReceipt | null {
  const ext = settlement?.extensions?.[RECEIPT_EXTENSION] as Partial<ReceiptExtension> | undefined;
  const r = ext?.info?.receipt;
  return r && r.format === "eip712" && r.payload && typeof r.signature === "string" ? r : null;
}

/** The address that signed a receipt, from the payload exactly as transmitted (§5.5 step 3). Throws on a malformed one. */
export async function receiptSigner(r: SignedReceipt): Promise<Address> {
  if (r.format !== "eip712") throw new Error("only EIP-712 receipts are read here");
  if (r.payload.version !== 1) throw new Error(`receipt version ${r.payload.version} is unknown`);
  return recoverTypedDataAddress({
    domain: RECEIPT_DOMAIN,
    types: RECEIPT_TYPES,
    primaryType: "Receipt",
    message: { ...r.payload, version: BigInt(r.payload.version), issuedAt: BigInt(r.payload.issuedAt) },
    signature: r.signature,
  });
}

/** Tells a receipt file from a signed check file (the verify page and CLI accept both). */
export const isReceipt = (x: unknown): x is SignedReceipt =>
  !!x && typeof x === "object" && (x as SignedReceipt).format === "eip712" && typeof (x as SignedReceipt).payload?.resourceUrl === "string";
