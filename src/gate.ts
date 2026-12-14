/**
 * Payer gate for x402 merchants: before settling a payment, read who the payer is on Aphrodel and
 * decide whether to serve it. The payer of an x402 payment is the address that signed it (`authorization.from`); for an
 * Aphrodel agent that is its session signer, which pays from a float its owner's policy caps.
 *
 * Two sources, same rules:
 * - `lens` (default): one free on-chain read of AphrodelLens.checkBySigner. Needs only an RPC.
 * - `check`: a signed Aphrodel check from the API (an API key; included checks, then credits), verified against the
 *   attestor before it is used. Use it when the decision must be provable later: keep the signed check.
 *
 * The gate never replaces the facilitator's verify and settle: it decides whether to go on to them.
 */
import { createPublicClient, defineChain, getAddress, http, isAddress, type Address, type PublicClient } from "viem";
import { decodeHeader, robinhoodChain, type TokenView } from "./shared";
import { AphrodelApi, readOnChain, verifyCheck, type CheckResponse } from "./core";
import { APHRODEL_MAINNET } from "./quick";

/** AphrodelLens.EffectiveStatus */
export const SESSION_STATUS = ["none", "active", "paused", "revoked", "expired"] as const;
export type SessionStatus = (typeof SESSION_STATUS)[number];

/** What the gate reads about a payer, from either source. */
export interface PayerReading {
  signer: Address;
  account: Address;
  agentId: bigint;
  status: SessionStatus;
  bound: boolean;
  installed: boolean;
  /** The signer also owns the account, so the policy's caps do not bind it. */
  signerIsAccountOwner: boolean;
  /** Paid Aphrodel verification and the attestor recorded it. */
  verified: boolean;
  /** At the last probe the agent's endpoints answered. */
  endpointsLive: boolean;
  /** The agent's registration proved control of its domain. */
  domainVerified: boolean;
  caps: TokenView[];
  source: "lens" | "check";
}

export interface PayerRules {
  /** A bound signer of an account with the module installed and an active session. Default true. */
  requireActive?: boolean;
  /** The signer is not also an owner of the account (its caps bind it). Default true. */
  requireBoundedSigner?: boolean;
  /** The owner's policy has a cap for the token being paid. Default true. */
  requireCapForToken?: boolean;
  /** The amount fits the policy's float for that token. Default false. */
  requireWithinFloat?: boolean;
  /** Aphrodel verification paid and recorded. Default false. */
  requireVerified?: boolean;
  /** Endpoints live at the last probe. Default false. */
  requireEndpointsLive?: boolean;
  /** Domain proven in the registration. Default false. */
  requireDomainVerified?: boolean;
}

export interface PaymentFacts {
  payer: Address;
  asset: Address;
  amount: bigint;
}

export interface PayerDecision {
  allow: boolean;
  /** Why the payment is refused, in plain words; empty when allowed. */
  reasons: string[];
  payment: PaymentFacts;
  reading: PayerReading | null;
  /** The signed check behind the decision, when the `check` source was used. */
  check?: CheckResponse;
}

const DEFAULT_RULES: Required<PayerRules> = {
  requireActive: true,
  requireBoundedSigner: true,
  requireCapForToken: true,
  requireWithinFloat: false,
  requireVerified: false,
  requireEndpointsLive: false,
  requireDomainVerified: false,
};

/** The payer, asset and amount of an x402 v2 payment: the `PAYMENT-SIGNATURE` header value or its decoded payload. */
export function paymentFacts(payment: string | Record<string, unknown>): PaymentFacts {
  let p: Record<string, unknown>;
  if (typeof payment === "string") {
    try {
      p = decodeHeader<Record<string, unknown>>(payment);
    } catch {
      throw new Error("The payment header is not base64 JSON.");
    }
  } else p = payment;
  const inner = (p.payload ?? {}) as { authorization?: { from?: string; value?: string }; permit2Authorization?: { from?: string; permitted?: { token?: string; amount?: string } } };
  const accepted = (p.accepted ?? {}) as { asset?: string };
  const from = inner.authorization?.from ?? inner.permit2Authorization?.from;
  const asset = accepted.asset ?? inner.permit2Authorization?.permitted?.token;
  const amount = inner.authorization?.value ?? inner.permit2Authorization?.permitted?.amount;
  if (!from || !isAddress(from)) throw new Error("The payment names no payer address.");
  if (!asset || !isAddress(asset)) throw new Error("The payment names no token.");
  if (!amount || !/^\d+$/.test(String(amount))) throw new Error("The payment names no amount.");
  return { payer: getAddress(from), asset: getAddress(asset), amount: BigInt(amount) };
}

type LensView = Awaited<ReturnType<typeof readOnChain>>;

/** A lens reading in the gate's terms. */
export function fromLens(v: LensView): PayerReading {
  return {
    signer: getAddress(v.signer),
    account: getAddress(v.account),
    agentId: v.agentId,
    status: SESSION_STATUS[v.status] ?? "none",
    bound: v.bound,
    installed: v.installed,
    signerIsAccountOwner: v.signerIsAccountOwner,
    verified: v.verified,
    // an attestation counts until it expires
    endpointsLive: v.attestation.endpointsLive && v.attestation.expiresAt > BigInt(Math.floor(Date.now() / 1000)),
    domainVerified: v.attestation.domainVerified && v.attestation.expiresAt > BigInt(Math.floor(Date.now() / 1000)),
    caps: v.caps.map((c) => ({ token: getAddress(c.token), perTx: c.perTx, perDay: c.perDay, floatMax: c.floatMax, spentToday: c.spentToday })),
    source: "lens",
  };
}

/** A verified signed check in the gate's terms. */
export function fromCheck(r: Awaited<ReturnType<typeof verifyCheck>>["result"]): PayerReading {
  return {
    signer: getAddress(r.signer),
    account: getAddress(r.account),
    agentId: r.agentId,
    status: SESSION_STATUS[r.status] ?? "none",
    bound: r.bound,
    installed: r.installed,
    signerIsAccountOwner: r.signerIsAccountOwner,
    verified: r.verified,
    endpointsLive: r.endpointsLive,
    domainVerified: r.domainVerified,
    caps: r.caps.map((c) => ({ ...c, token: getAddress(c.token) })),
    source: "check",
  };
}

/** The rules applied to one reading. Pure: no network. */
export function judgePayer(reading: PayerReading, payment: PaymentFacts, rules: PayerRules = {}): string[] {
  const r = { ...DEFAULT_RULES, ...rules };
  const reasons: string[] = [];
  if (r.requireActive) {
    if (!reading.bound) reasons.push("The payer is not an Aphrodel agent signer.");
    else if (!reading.installed) reasons.push("The payer's account does not have the Aphrodel policy module installed.");
    else if (reading.status !== "active") reasons.push(`The payer's session is ${reading.status}.`);
  }
  if (r.requireBoundedSigner && reading.bound && reading.signerIsAccountOwner) reasons.push("The payer also owns its account, so its policy caps do not bind it.");
  const cap = reading.caps.find((c) => c.token.toLowerCase() === payment.asset.toLowerCase());
  if (r.requireCapForToken && !cap) reasons.push("The payer's policy sets no cap for this token.");
  if (r.requireWithinFloat && cap && payment.amount > cap.floatMax) reasons.push("The amount is above the float the payer's policy allows for this token.");
  if (r.requireVerified && !reading.verified) reasons.push("The payer's agent has no Aphrodel verification.");
  if (r.requireEndpointsLive && !reading.endpointsLive) reasons.push("The payer's agent endpoints did not answer at the last probe.");
  if (r.requireDomainVerified && !reading.domainVerified) reasons.push("The payer's agent has not proven its domain.");
  return reasons;
}

export interface PayerGateOptions {
  /** A public client on the payment's chain. Defaults to Robinhood Chain over `rpcUrl` or Aphrodel's default RPC. */
  publicClient?: PublicClient;
  rpcUrl?: string;
  /** AphrodelLens; defaults to Aphrodel on Robinhood Chain. */
  lens?: Address;
  /** Use a signed check from the API in place of the lens. */
  check?: { apiKey: string; apiUrl?: string; attestor?: Address };
  rules?: PayerRules;
}

function clientFor(opts: PayerGateOptions): PublicClient {
  if (opts.publicClient) return opts.publicClient;
  const rpcUrl = opts.rpcUrl ?? APHRODEL_MAINNET.rpcUrl;
  const chain = defineChain({ ...robinhoodChain, rpcUrls: { default: { http: [rpcUrl] } } });
  return createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient;
}

/**
 * Decides whether to serve an x402 payment, from the payer's Aphrodel reading. Pass the `PAYMENT-SIGNATURE` header value
 * (or the decoded payload). A payment it cannot read is refused with the reason; a reading that fails (RPC or API down)
 * throws, so the caller chooses whether to fail open or closed.
 */
export async function payerGate(payment: string | Record<string, unknown>, opts: PayerGateOptions = {}): Promise<PayerDecision> {
  let facts: PaymentFacts;
  try {
    facts = paymentFacts(payment);
  } catch (e) {
    const zero = "0x0000000000000000000000000000000000000000" as Address;
    return { allow: false, reasons: [e instanceof Error ? e.message : "The payment could not be read."], payment: { payer: zero, asset: zero, amount: 0n }, reading: null };
  }
  const publicClient = clientFor(opts);
  if (opts.check) {
    const attestor = opts.check.attestor ?? APHRODEL_MAINNET.attestor;
    if (!attestor) throw new Error("Provide the Aphrodel attestor address for this network.");
    const res = await new AphrodelApi(opts.check.apiUrl ?? APHRODEL_MAINNET.apiUrl, opts.check.apiKey).checkPayer(facts.payer);
    const v = await verifyCheck(publicClient, attestor, res, { payer: facts.payer });
    if (!v.ok) return { allow: false, reasons: [`The signed check did not verify: ${v.reason}.`], payment: facts, reading: null, check: res };
    const reading = fromCheck(v.result);
    const reasons = judgePayer(reading, facts, opts.rules);
    return { allow: reasons.length === 0, reasons, payment: facts, reading, check: res };
  }
  const lens = opts.lens ?? APHRODEL_MAINNET.lens;
  if (!lens) throw new Error("Provide the AphrodelLens address for this network.");
  const reading = fromLens(await readOnChain(publicClient, lens, facts.payer));
  const reasons = judgePayer(reading, facts, opts.rules);
  return { allow: reasons.length === 0, reasons, payment: facts, reading };
}

/**
 * The gate as Express or Connect middleware: requests without a payment pass through (your x402 middleware answers
 * them with a 402); a payment the gate refuses gets a 403 with the reasons; an allowed one continues with the decision
 * on `req.aphrodel`. A failed reading answers 503 unless `failOpen` is set.
 */
export function payerGateMiddleware(opts: PayerGateOptions & { failOpen?: boolean } = {}) {
  return async (
    req: { headers: Record<string, string | string[] | undefined>; aphrodel?: PayerDecision },
    res: { status: (code: number) => { json: (body: unknown) => unknown } },
    next: (err?: unknown) => void,
  ) => {
    const header = req.headers["payment-signature"];
    if (!header || Array.isArray(header)) return next();
    let decision: PayerDecision;
    try {
      decision = await payerGate(header, opts);
    } catch {
      if (opts.failOpen) return next();
      return res.status(503).json({ error: "The payer's Aphrodel reading is not available. Retry in a few seconds." });
    }
    if (!decision.allow) return res.status(403).json({ error: "Payment refused by the payer gate.", reasons: decision.reasons });
    req.aphrodel = decision;
    return next();
  };
}
