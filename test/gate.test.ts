import { describe, expect, it } from "vitest";
import { getAddress, type PublicClient } from "viem";
import { encodeHeader } from "../src/shared";
import { judgePayer, payerGate, payerGateMiddleware, paymentFacts, type PayerDecision, type PayerReading } from "../src/gate";

const USDG = getAddress("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
const OTHER = getAddress("0x0000000000000000000000000000000000000abc");
const SIGNER = getAddress("0x6f5EA6b9a46f236d4255095a2fB6D58125222f65");
const ACCOUNT = getAddress("0x99cC1a3bE8576805004Ca45414E64e2865434AF1");
const LENS = getAddress("0xe76aEC51f2e5f8a9919D7B2Bd11FdB2Aba71F752");

const payload = (from: string = SIGNER, value = "250000", asset: string = USDG) => ({
  x402Version: 2,
  accepted: { scheme: "exact", network: "eip155:4663", amount: value, asset, payTo: OTHER, maxTimeoutSeconds: 300, extra: {} },
  payload: { signature: "0x00", authorization: { from, to: OTHER, value, validAfter: "0", validBefore: "9999999999", nonce: `0x${"11".repeat(32)}` } },
});

const reading = (over: Partial<PayerReading> = {}): PayerReading => ({
  signer: SIGNER,
  account: ACCOUNT,
  agentId: 26692n,
  status: "active",
  bound: true,
  installed: true,
  signerIsAccountOwner: false,
  verified: true,
  endpointsLive: true,
  domainVerified: false,
  caps: [{ token: USDG, perTx: 1_000_000n, perDay: 10_000_000n, floatMax: 5_000_000n, spentToday: 0n }],
  source: "lens",
  ...over,
});

/** A lens view as viem returns it for AphrodelLens.checkBySigner. */
const lensView = (over: Record<string, unknown> = {}) => ({
  signer: SIGNER,
  account: ACCOUNT,
  agentId: 26692n,
  sessionEpoch: 1n,
  sessionCreatedAt: 1n,
  owner: OTHER,
  bound: true,
  installed: true,
  status: 1,
  accountKind: 1,
  signerIsAccountOwner: false,
  otherAccountModules: false,
  signerHasCode: false,
  policyHash: `0x${"00".repeat(32)}`,
  caps: [{ token: USDG, perTx: 1_000_000n, perDay: 10_000_000n, floatMax: 5_000_000n, spentToday: 0n }],
  targets: [],
  policyValidUntil: 0n,
  increaseDelay: 3600,
  pendingHash: `0x${"00".repeat(32)}`,
  pendingReadyAt: 0n,
  validFor: 0n,
  verified: true,
  paidAt: 1n,
  attestation: { observedAt: 1n, expiresAt: 9_999_999_999n, endpointsLive: true, registrationValid: true, domainVerified: false, registrationHash: `0x${"00".repeat(32)}`, attester: OTHER },
  ...over,
});
const clientReturning = (view: unknown) => ({ readContract: async () => view }) as unknown as PublicClient;

describe("paymentFacts", () => {
  it("reads the payer, token and amount from the header value or the payload", () => {
    const facts = { payer: SIGNER, asset: USDG, amount: 250_000n };
    expect(paymentFacts(encodeHeader(payload()))).toEqual(facts);
    expect(paymentFacts(payload(SIGNER.toLowerCase()))).toEqual(facts);
  });

  it("reads a Permit2 payment", () => {
    const p = { x402Version: 2, accepted: { asset: OTHER }, payload: { signature: "0x00", permit2Authorization: { from: SIGNER, permitted: { token: OTHER, amount: "7" } } } };
    expect(paymentFacts(p)).toEqual({ payer: SIGNER, asset: OTHER, amount: 7n });
  });

  it("says what is missing", () => {
    expect(() => paymentFacts("not base64 json")).toThrow(/base64 JSON/);
    expect(() => paymentFacts({ payload: {} })).toThrow(/payer/);
    expect(() => paymentFacts(payload(SIGNER, "-1"))).toThrow(/amount/);
  });
});

describe("judgePayer", () => {
  const facts = paymentFacts(payload());

  it("allows an active, bounded agent signer with a cap for the token", () => {
    expect(judgePayer(reading(), facts)).toEqual([]);
  });

  it("refuses an address that is not an agent signer, a missing module and an inactive session", () => {
    expect(judgePayer(reading({ bound: false, caps: [] }), facts)).toEqual(["The payer is not an Aphrodel agent signer.", "The payer's policy sets no cap for this token."]);
    expect(judgePayer(reading({ installed: false }), facts)).toEqual(["The payer's account does not have the Aphrodel policy module installed."]);
    expect(judgePayer(reading({ status: "paused" }), facts)).toEqual(["The payer's session is paused."]);
  });

  it("refuses a signer that owns its account and a token without a cap", () => {
    expect(judgePayer(reading({ signerIsAccountOwner: true }), facts)).toEqual(["The payer also owns its account, so its policy caps do not bind it."]);
    expect(judgePayer(reading(), paymentFacts(payload(SIGNER, "1", OTHER)))).toEqual(["The payer's policy sets no cap for this token."]);
  });

  it("applies the optional rules only when asked", () => {
    const big = paymentFacts(payload(SIGNER, "6000000"));
    const r = reading({ verified: false, endpointsLive: false });
    expect(judgePayer(r, big)).toEqual([]);
    expect(judgePayer(r, big, { requireWithinFloat: true, requireVerified: true, requireEndpointsLive: true, requireDomainVerified: true })).toEqual([
      "The amount is above the float the payer's policy allows for this token.",
      "The payer's agent has no Aphrodel verification.",
      "The payer's agent endpoints did not answer at the last probe.",
      "The payer's agent has not proven its domain.",
    ]);
    expect(judgePayer(reading({ bound: false, caps: [] }), facts, { requireActive: false, requireCapForToken: false })).toEqual([]);
  });
});

describe("payerGate", () => {
  it("decides from one lens read", async () => {
    const d = await payerGate(encodeHeader(payload()), { publicClient: clientReturning(lensView()), lens: LENS });
    expect(d.allow).toBe(true);
    expect(d.reading?.status).toBe("active");
    expect(d.reading?.source).toBe("lens");
  });

  it("treats an expired attestation as not live", async () => {
    const view = lensView({ attestation: { ...lensView().attestation, expiresAt: 1n } });
    const d = await payerGate(payload(), { publicClient: clientReturning(view), lens: LENS, rules: { requireEndpointsLive: true } });
    expect(d.allow).toBe(false);
    expect(d.reasons).toEqual(["The payer's agent endpoints did not answer at the last probe."]);
  });

  it("refuses a payment it cannot read without touching the chain", async () => {
    const client = { readContract: async () => { throw new Error("no read expected"); } } as unknown as PublicClient;
    const d = await payerGate("%%%", { publicClient: client, lens: LENS });
    expect(d.allow).toBe(false);
    expect(d.reasons[0]).toMatch(/base64 JSON/);
  });
});

describe("payerGateMiddleware", () => {
  const run = async (headers: Record<string, string>, view: unknown, extra: { failOpen?: boolean } = {}) => {
    let status = 0;
    let body: unknown;
    let nexted = false;
    const req: { headers: Record<string, string>; aphrodel?: PayerDecision } = { headers };
    await payerGateMiddleware({ publicClient: clientReturning(view), lens: LENS, ...extra })(req, { status: (c) => ((status = c), { json: (b) => (body = b) }) }, () => (nexted = true));
    return { status, body, nexted, req };
  };

  it("passes requests without a payment and allowed payments, refuses the rest with reasons", async () => {
    expect((await run({}, lensView())).nexted).toBe(true);
    const ok = await run({ "payment-signature": encodeHeader(payload()) }, lensView());
    expect(ok.nexted).toBe(true);
    expect(ok.req.aphrodel?.allow).toBe(true);
    const no = await run({ "payment-signature": encodeHeader(payload()) }, lensView({ bound: false, caps: [] }));
    expect(no.status).toBe(403);
    expect((no.body as { reasons: string[] }).reasons[0]).toBe("The payer is not an Aphrodel agent signer.");
  });

  it("answers 503 when the reading fails, or passes with failOpen", async () => {
    const broken = { get attestation(): never { throw new Error("rpc down"); } };
    expect((await run({ "payment-signature": encodeHeader(payload()) }, broken)).status).toBe(503);
    expect((await run({ "payment-signature": encodeHeader(payload()) }, broken, { failOpen: true })).nexted).toBe(true);
  });
});
