import {
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAbiItem,
  getAddress,
  hashTypedData,
  keccak256,
  recoverTypedDataAddress,
  toHex,
  type Account,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import {
  iMerchantSplitterAbi,
  iMerchantSplitterFactoryAbi,
  permit2Domain,
  permit2WitnessTypes,
  HEADER_REQUIRED,
  HEADER_SIGNATURE,
  X402_VERSION,
  CHECK_VERSIONS,
  checkDomain,
  checkTypesFor,
  consentDomain,
  consentTypes,
  decodeHeader,
  encodeHeader,
  aphrodelAttestorAbi,
  aphrodelLensAbi,
  aphrodelPolicyModuleAbi,
  transferWithAuthorizationTypes,
  type FacilitatorRequest,
  type Permit2Authorization,
  type PublicPaymentPayload,
  type PublicPaymentRequirements,
  type VerifyResponse,
  type CheckResult,
  type CheckResultV2,
  type CheckVersion,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type ReceiptResponse,
} from "./shared";
import { guardPayee, type PayeeGuard } from "./payee";
import { ChannelPayer, type ChannelOptions } from "./channels";
import { hireTerms, jobCalls, openJob, sendJobCall, type HireOptions, type JobAction } from "./jobs";
import { sendReview, type ReviewOptions } from "./reviews";

// ------------------------------------------------------------------ policy

export interface TokenCap {
  token: Address;
  perTx: bigint;
  perDay: bigint;
  floatMax: bigint;
}
export interface Target {
  target: Address;
  selector: Hex;
}
export interface Policy {
  caps: TokenCap[];
  targets: Target[];
  validUntil: bigint;
  increaseDelay: number;
}

const policyAbiType = [
  {
    type: "tuple",
    components: [
      { name: "caps", type: "tuple[]", components: [
        { name: "token", type: "address" }, { name: "perTx", type: "uint128" }, { name: "perDay", type: "uint128" }, { name: "floatMax", type: "uint128" },
      ] },
      { name: "targets", type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "selector", type: "bytes4" }] },
      { name: "validUntil", type: "uint64" },
      { name: "increaseDelay", type: "uint32" },
    ],
  },
] as const;

/** keccak256(abi.encode(policy)), the module's policyHash. */
export const policyHash = (p: Policy): Hex => keccak256(encodeAbiParameters(policyAbiType, [p]));

// ------------------------------------------------------------------ operator

/** The signer's consent to a session (08 §5.2). The SDK signs it with the fresh signer key it generated. */
export async function signSessionConsent(
  signer: Account,
  args: { chainId: number; module: Address; account: Address; agentId: bigint; policy: Policy },
): Promise<Hex> {
  if (!signer.signTypedData) throw new Error("Signing needs an account that supports signTypedData.");
  return signer.signTypedData({
    domain: consentDomain(args.chainId, args.module),
    types: consentTypes,
    primaryType: "SessionConsent",
    message: { account: args.account, agentId: args.agentId, policyHash: policyHash(args.policy) },
  });
}

/** Calldata the operator's account sends to the module (for example through Safe `execTransaction`). */
export const operatorCalls = {
  openSession: (agentId: bigint, signer: Address, policy: Policy, consent: Hex) =>
    encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "openSession", args: [agentId, signer, policy, consent] }),
  decreasePolicy: (agentId: bigint, policy: Policy) =>
    encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "decreasePolicy", args: [agentId, policy] }),
  proposeIncrease: (agentId: bigint, policy: Policy) =>
    encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "proposeIncrease", args: [agentId, policy] }),
  applyIncrease: (agentId: bigint) => encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "applyIncrease", args: [agentId] }),
  cancelIncrease: (agentId: bigint) => encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "cancelIncrease", args: [agentId] }),
  pause: (agentId: bigint) => encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "pause", args: [agentId] }),
  unpause: (agentId: bigint) => encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "unpause", args: [agentId] }),
  revoke: (agentId: bigint) => encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "revoke", args: [agentId] }),
  payVerification: (agentId: bigint, expectedOwner: Address, maxFee: bigint) =>
    encodeFunctionData({ abi: aphrodelAttestorAbi, functionName: "payVerification", args: [agentId, expectedOwner, maxFee] }),
};

/** ERC-8004 `setAgentWallet` digest the new wallet must sign (EIP-712 or ERC-1271). */
export function agentWalletDigest(args: { chainId: number; registry: Address; agentId: bigint; newWallet: Address; owner: Address; deadline: bigint }): Hex {
  return hashTypedData({
    domain: { name: "ERC8004IdentityRegistry", version: "1", chainId: args.chainId, verifyingContract: args.registry },
    types: { AgentWalletSet: [
      { name: "agentId", type: "uint256" }, { name: "newWallet", type: "address" }, { name: "owner", type: "address" }, { name: "deadline", type: "uint256" },
    ] },
    primaryType: "AgentWalletSet",
    message: { agentId: args.agentId, newWallet: args.newWallet, owner: args.owner, deadline: args.deadline },
  });
}

// ------------------------------------------------------------------ agent

export class AgentClient {
  constructor(
    readonly wallet: WalletClient & { account: Account },
    readonly publicClient: PublicClient,
    readonly module: Address,
  ) {}

  get signer(): Address {
    return this.wallet.account.address;
  }

  async session(): Promise<{ account: Address; agentId: bigint }> {
    const [account, agentId] = await this.publicClient.readContract({ address: this.module, abi: aphrodelPolicyModuleAbi, functionName: "signerOf", args: [this.signer] });
    if (account === "0x0000000000000000000000000000000000000000") throw new Error("No Aphrodel session is registered for this signer address.");
    return { account, agentId };
  }

  /** Remaining today and float headroom per capped token. */
  async getAllowance(): Promise<{ token: Address; remainingToday: bigint; floatHeadroom: bigint; perTx: bigint }[]> {
    const { account, agentId } = await this.session();
    const policy = await this.publicClient.readContract({ address: this.module, abi: aphrodelPolicyModuleAbi, functionName: "getPolicy", args: [account, agentId] });
    const out = [];
    for (const c of policy.caps) {
      const spent = await this.publicClient.readContract({ address: this.module, abi: aphrodelPolicyModuleAbi, functionName: "spentToday", args: [account, agentId, c.token] });
      const bal = c.token === "0x0000000000000000000000000000000000000000"
        ? await this.publicClient.getBalance({ address: this.signer })
        : await this.publicClient.readContract({ address: c.token, abi: erc20Abi, functionName: "balanceOf", args: [this.signer] });
      out.push({ token: c.token, perTx: c.perTx, remainingToday: c.perDay > spent ? c.perDay - spent : 0n, floatHeadroom: c.floatMax > bal ? c.floatMax - bal : 0n });
    }
    return out;
  }

  /** Tops up the float so the signer holds at least `needed` of `token`, within the caps. */
  async ensureFloat(token: Address, needed: bigint): Promise<Hex | null> {
    const bal = await this.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [this.signer] });
    if (bal >= needed) return null;
    const allowance = (await this.getAllowance()).find((a) => a.token.toLowerCase() === token.toLowerCase());
    if (!allowance) throw new Error("The session policy sets no cap for this token.");
    let amount = needed - bal;
    if (amount > allowance.perTx) amount = allowance.perTx;
    if (amount > allowance.floatHeadroom) amount = allowance.floatHeadroom;
    if (amount > allowance.remainingToday) amount = allowance.remainingToday;
    if (amount + bal < needed) throw new Error("This payment would exceed today's session caps.");
    const hash = await this.wallet.writeContract({ address: this.module, abi: aphrodelPolicyModuleAbi, functionName: "topUp", args: [token, amount], chain: null, account: this.wallet.account });
    await this.publicClient.waitForTransactionReceipt({ hash });
    return hash;
  }

  /** Tops up native gas when NATIVE is capped. The first ETH must come from the operator. */
  async ensureGas(min: bigint): Promise<Hex | null> {
    const bal = await this.publicClient.getBalance({ address: this.signer });
    if (bal >= min) return null;
    if (bal === 0n) throw new Error("The signer holds 0 ETH. Send its first gas from the operator wallet.");
    const allowance = (await this.getAllowance()).find((a) => a.token === "0x0000000000000000000000000000000000000000");
    if (!allowance) throw new Error("The session policy sets no cap for native gas.");
    let amount = min - bal;
    for (const lim of [allowance.perTx, allowance.floatHeadroom, allowance.remainingToday]) if (amount > lim) amount = lim;
    const hash = await this.wallet.writeContract({ address: this.module, abi: aphrodelPolicyModuleAbi, functionName: "topUp", args: ["0x0000000000000000000000000000000000000000", amount], chain: null, account: this.wallet.account });
    await this.publicClient.waitForTransactionReceipt({ hash });
    return hash;
  }

  /** Signs an EIP-3009 authorization for an x402 `exact` requirement. */
  async signPayment(req: PaymentRequirements, chainId: number, resource?: PaymentPayload["resource"]): Promise<PaymentPayload> {
    const now = BigInt(Math.floor(Date.now() / 1000));
    const authorization = {
      from: this.signer,
      to: getAddress(req.payTo),
      value: BigInt(req.amount),
      validAfter: now - 60n,
      validBefore: now + BigInt(req.maxTimeoutSeconds),
      nonce: toHex(crypto.getRandomValues(new Uint8Array(32))),
    };
    const signature = await this.wallet.signTypedData({
      account: this.wallet.account,
      domain: { name: req.extra.name, version: req.extra.version, chainId, verifyingContract: getAddress(req.asset) },
      types: transferWithAuthorizationTypes,
      primaryType: "TransferWithAuthorization",
      message: authorization,
    });
    return {
      x402Version: X402_VERSION,
      resource,
      accepted: req,
      payload: {
        signature,
        authorization: {
          from: authorization.from,
          to: authorization.to,
          value: authorization.value.toString(),
          validAfter: authorization.validAfter.toString(),
          validBefore: authorization.validBefore.toString(),
          nonce: authorization.nonce,
        },
      },
    };
  }

  private channelPayer: ChannelPayer | null = null;

  /** The channel client for this signer; one per AgentClient, so its channel state is kept between calls. */
  async channels(opts: ChannelOptions = {}): Promise<ChannelPayer> {
    if (this.channelPayer) return this.channelPayer;
    const chainId = await this.publicClient.getChainId();
    const { account, agentId } = await this.session();
    const policy = await this.publicClient.readContract({ address: this.module, abi: aphrodelPolicyModuleAbi, functionName: "getPolicy", args: [account, agentId] });
    const tokens = policy.caps.map((c) => c.token).filter((t) => t !== "0x0000000000000000000000000000000000000000");
    this.channelPayer = new ChannelPayer(this.wallet, this.publicClient, `eip155:${chainId}`, tokens, (token, amount) => this.ensureFloat(token, amount), opts);
    return this.channelPayer;
  }

  /**
   * fetch that pays an x402 402 from the float, topping it up within the caps first. With `opts.payee`, the resource's
   * site is checked first and a payee that fails the rule throws `PayeeRefused` before anything is signed or topped up.
   * With `opts.channel`, a 402 that offers USDG channels (`batch-settlement`) is paid from one channel deposit and a
   * voucher per request; otherwise with one `exact` payment.
   */
  async x402Fetch(url: string, init: RequestInit = {}, opts: { payee?: PayeeGuard; channel?: ChannelOptions } = {}): Promise<Response> {
    const first = await fetch(url, init);
    if (first.status !== 402) return first;
    const header = first.headers.get(HEADER_REQUIRED);
    if (!header) return first;
    const required = decodeHeader<PaymentRequired>(header);
    if (opts.channel) {
      const payer = await this.channels(opts.channel);
      if (payer.offers(required as never)) {
        if (opts.payee) await guardPayee(url, opts.payee);
        return payer.pay(url, init, first);
      }
    }
    const chainId = await this.publicClient.getChainId();
    const req = required.accepts.find((a) => a.scheme === "exact" && a.network === `eip155:${chainId}`);
    if (!req) return first;
    if (opts.payee) await guardPayee(url, opts.payee);
    await this.ensureFloat(getAddress(req.asset), BigInt(req.amount));
    const payload = await this.signPayment(req, chainId, required.resource);
    const headers = new Headers(init.headers);
    headers.set(HEADER_SIGNATURE, encodeHeader(payload));
    return fetch(url, { ...init, headers });
  }

  /**
   * Hires an ERC-8004 agent for one job (release "jobs"): tops up the float for the price within the session caps, then
   * funds the job in the escrow from the signer. Returns the job id; the price stays in escrow until the job settles.
   */
  async hireAgent(escrow: Address, usdg: Address, opts: HireOptions): Promise<{ jobId: Hex; hash: Hex }> {
    const terms = hireTerms(opts);
    await this.ensureFloat(usdg, terms.amount);
    return openJob(this.wallet, this.publicClient, escrow, usdg, terms);
  }

  /** One escrow action from the signer: accept (with a 1 to 5 rating) or dispute a job it opened, deliver or decline one it was hired for, or a deadline action. */
  async jobAction(escrow: Address, action: JobAction, jobId: Hex, arg?: string | number): Promise<Hex> {
    const data =
      action === "accept" ? jobCalls.accept(jobId, Number(arg ?? 5))
      : action === "resolve" ? jobCalls.resolve(jobId, Number(arg))
      : action === "deliver" ? jobCalls.deliver(jobId, String(arg ?? ""), typeof arg === "string" && /^(https?|ipfs|ar):\/\//.test(arg) ? arg : "")
      : jobCalls[action](jobId);
    return sendJobCall(this.wallet, this.publicClient, escrow, data);
  }

  /**
   * Reviews an agent this signer paid, on the ERC-8004 reputation registry: a whole score from 0 to 100, tagged as an
   * Aphrodel paid review, with the settlement transaction or job id as proof. Aphrodel's reading counts it because this
   * signer paid the agent.
   */
  async reviewAgent(agentId: bigint, score: number, opts: ReviewOptions = {}): Promise<Hex> {
    return sendReview(this.wallet, this.publicClient, agentId, score, opts);
  }
}

// ------------------------------------------------------------------ counterparty

export interface CheckResponse {
  result: Record<string, unknown>;
  signature: Hex;
  checkSigner: Address;
  domain: { name: string; version: string; chainId: number; verifyingContract: Address };
  extras: { targets: Target[]; coverage: string; probe: { probedAt: number; fresh: boolean } | null };
}

const BIG = new Set([
  "agentId", "sessionEpoch", "sessionCreatedAt", "paidAt", "policyValidUntil", "pendingReadyAt", "validFor", "probedAt", "issuedAt", "validUntil", "blockNumber",
  "stakeActive", "stakeLeaving", "stakeLeavingAt", "stakeLockedUntil",
]);

/** Parses the JSON check result (decimal strings) back into typed values. Version 2 adds the stake fields. */
export function parseCheck(raw: Record<string, unknown>): CheckResult & Partial<Pick<CheckResultV2, "stakeActive" | "stakeLeaving" | "stakeLeavingAt" | "stakeLockedUntil" | "stakedBy">> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "caps") {
      out.caps = (v as Record<string, string>[]).map((c) => ({ token: c.token, perTx: BigInt(c.perTx!), perDay: BigInt(c.perDay!), floatMax: BigInt(c.floatMax!), spentToday: BigInt(c.spentToday!) }));
    } else out[k] = BIG.has(k) ? BigInt(v as string) : v;
  }
  return out as unknown as CheckResult;
}

/**
 * Verifies a signed check offline plus one on-chain read: EIP-712 domain bound to this chain and attestor, the signer
 * is an active check signer, and the result is still within its validity window. Accepts version 1 and version 2
 * (adds `stakeActive`, `stakeLeaving`, `stakeLeavingAt`, `stakeLockedUntil`, `stakedBy`). Only the version is taken from the response; the
 * name, chain and attestor are always the caller's, so a result cannot be passed off under another domain or version.
 */
export async function verifyCheck(
  publicClient: PublicClient,
  attestor: Address,
  res: CheckResponse,
  opts: { now?: bigint; payer?: Address } = {},
): Promise<{ ok: boolean; reason?: string; version?: CheckVersion; result: CheckResult & Partial<CheckResultV2> }> {
  const result = parseCheck(res.result);
  const version = res.domain?.version as CheckVersion;
  if (!CHECK_VERSIONS.includes(version)) return { ok: false, reason: "unsupported check version", result };
  const v2Fields = ["stakeActive", "stakeLeaving", "stakeLeavingAt", "stakeLockedUntil", "stakedBy"] as const;
  const hasV2 = v2Fields.map((f) => f in res.result);
  if (version === "2" ? !hasV2.every(Boolean) : hasV2.some(Boolean)) return { ok: false, reason: "result fields disagree with the check version", result };
  const chainId = await publicClient.getChainId();
  const domain = checkDomain(chainId, attestor, version);
  let recovered: Address;
  try {
    recovered = await recoverTypedDataAddress({ domain, types: checkTypesFor(version), primaryType: "CheckResult", message: result as never, signature: res.signature });
  } catch {
    return { ok: false, reason: "invalid signature", version, result };
  }
  const active = await publicClient.readContract({ address: attestor, abi: aphrodelAttestorAbi, functionName: "isCheckSigner", args: [recovered] });
  if (!active) return { ok: false, reason: "signer is not an active check signer", version, result };
  const now = opts.now ?? BigInt(Math.floor(Date.now() / 1000));
  if (result.validUntil < now) return { ok: false, reason: "expired check", version, result };
  if (opts.payer && result.signer.toLowerCase() !== opts.payer.toLowerCase()) return { ok: false, reason: "check names a different address", version, result };
  return { ok: true, version, result };
}

export class AphrodelApi {
  constructor(readonly baseUrl: string, readonly apiKey?: string) {}

  async checkPayer(address: Address): Promise<CheckResponse> {
    const r = await fetch(`${this.baseUrl}/v1/check/by-signer/${address}`, { headers: { authorization: `Bearer ${this.apiKey}` } });
    if (!r.ok) throw new Error(((await r.json()) as { error?: string }).error ?? `HTTP ${r.status}`);
    return (await r.json()) as CheckResponse;
  }

  async checkAgent(agentId: bigint, account: Address): Promise<CheckResponse> {
    const r = await fetch(`${this.baseUrl}/v1/check/by-agent/${agentId}?account=${account}`, { headers: { authorization: `Bearer ${this.apiKey}` } });
    if (!r.ok) throw new Error(((await r.json()) as { error?: string }).error ?? `HTTP ${r.status}`);
    return (await r.json()) as CheckResponse;
  }

  /**
   * Buys a credit pack (or, with `product: "plan"`, the platform plan) over x402 from an EOA holding USDG. Returns the
   * API key on the first purchase. Every address also gets a monthly allowance of free checks (see `/v1/pricing`).
   */
  static async buyCredits(
    baseUrl: string,
    payer: AgentClient | (WalletClient & { account: Account }),
    publicClient: PublicClient,
    product: "pack" | "plan" = "pack",
  ): Promise<{ apiKey?: string; credits: string; planUntil?: string | null }> {
    const url = `${baseUrl}/v1/credits${product === "plan" ? "?product=plan" : ""}`;
    const first = await fetch(url, { method: "POST" });
    if (first.status !== 402) throw new Error(`Expected 402, got ${first.status}`);
    const required = decodeHeader<PaymentRequired>(first.headers.get(HEADER_REQUIRED)!);
    const chainId = await publicClient.getChainId();
    const req = required.accepts.find((a) => a.network === `eip155:${chainId}`)!;
    const client = payer instanceof AgentClient ? payer : new AgentClient(payer, publicClient, "0x0000000000000000000000000000000000000000");
    const payload = await client.signPayment(req, chainId, required.resource);
    for (let i = 0; i < 10; i++) {
      const r = await fetch(url, { method: "POST", headers: { [HEADER_SIGNATURE]: encodeHeader(payload) } });
      if (r.status === 202) {
        await new Promise((res) => setTimeout(res, 2_000));
        continue;
      }
      const body = (await r.json()) as { apiKey?: string; credits?: string; planUntil?: string | null; error?: string };
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
      return { apiKey: body.apiKey, credits: body.credits ?? "0", planUntil: body.planUntil };
    }
    throw new Error("Payment awaiting confirmation. Retry in a few seconds.");
  }
}

/** Reads the public, unsigned on-chain view directly (no API). */
export async function readOnChain(publicClient: PublicClient, lens: Address, signer: Address) {
  return publicClient.readContract({ address: lens, abi: aphrodelLensAbi, functionName: "checkBySigner", args: [signer] });
}

// ------------------------------------------------------------------ x402 facilitator

/** Merchant contract calls. `create` makes the merchant's payment address (anyone may send it for the merchant);
 * `forward` sends what the payment address holds of one token to the merchant, minus Aphrodel's fee. */
export const facilitatorCalls = {
  create: (merchant: Address) => encodeFunctionData({ abi: iMerchantSplitterFactoryAbi, functionName: "create", args: [merchant] }),
  forward: (token: Address) => encodeFunctionData({ abi: iMerchantSplitterAbi, functionName: "forward", args: [token] }),
};

export interface MerchantView {
  merchant: Address;
  /** The merchant's payment address: the x402 `payTo`. Known before it is created. */
  splitter: Address;
  created: boolean;
  feeBps: number;
  discountBps: number;
  stakeUsd: string;
  badge: boolean;
  badgeMinStakeUsd: string;
  profile: { name: string | null; url: string | null; description: string | null } | null;
  lastForwardAt: number | null;
  settled30d: { asset: Address; payments: number; amount: string }[];
}

/** POST /v1/x402/settle. `extensions` carries x402 v2 extensions such as `offer-receipt` (a signed receipt). */
export interface SettlementResponse {
  success: boolean;
  transaction: Hex | "";
  network: string;
  payer: Address | "";
  errorReason?: string;
  extensions?: Record<string, unknown>;
}

export interface SupportedKind {
  x402Version: 2;
  scheme: "exact";
  network: string;
  asset: Address;
  extra: { assetTransferMethod: "eip3009" | "permit2"; name?: string; version?: string; proxy?: Address; permit2?: Address };
}

/** Aphrodel's public x402 facilitator (`/v1/x402/`) and merchant pages (`/v1/merchants/`). */
export class FacilitatorApi {
  constructor(readonly baseUrl: string) {}

  private async call<T>(path: string, init?: RequestInit): Promise<T> {
    const r = await fetch(`${this.baseUrl}${path}`, init);
    const body = (await r.json().catch(() => ({}))) as T & { error?: string };
    if (r.status === 404 && !body.error) throw new Error("This API has no x402 facilitator.");
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
    return body;
  }
  private post<T>(path: string, body: unknown) {
    return this.call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  supported = () => this.call<{ kinds: SupportedKind[]; feeBps: number }>("/v1/x402/supported");
  verify = (req: FacilitatorRequest) => this.post<VerifyResponse>("/v1/x402/verify", req);
  /** Settles a payment; a successful answer carries a signed receipt in `extensions["offer-receipt"]` (`receiptOf` reads it). */
  settle = (req: FacilitatorRequest) => this.post<SettlementResponse>("/v1/x402/settle", req);
  /** The signed receipt of a settlement made here, by its transaction hash. */
  receipt = (transaction: Hex) => this.call<ReceiptResponse>(`/v1/x402/receipts/${transaction}`);
  merchant = (address: Address) => this.call<MerchantView>(`/v1/merchants/${address}`);
  directory = () => this.call<{ merchants: { merchant: Address; splitter: Address; name: string; url: string | null; description: string | null; stakeUsd: string }[] }>("/v1/merchants");

  /** Writes the merchant's public profile: signs the one-time message with the merchant's wallet, then saves it. */
  async saveProfile(wallet: WalletClient, merchant: Address, profile: { name: string; url?: string; description?: string }): Promise<void> {
    const n = await this.call<{ nonce: string; message: string }>(`/v1/merchants/profile/nonce?address=${merchant}`);
    const signature = await wallet.signMessage({ account: wallet.account ?? merchant, message: n.message });
    await this.post("/v1/merchants/profile", { merchant, nonce: n.nonce, signature, ...profile });
  }
}

/**
 * Signs an x402 payment over Permit2, for a token without EIP-3009. The payer approves Permit2 once; each payment is
 * one signature naming the amount, the proxy as spender and the merchant's payment address as witness.
 */
export async function signPermit2Payment(
  wallet: WalletClient,
  args: { chainId: number; requirements: PublicPaymentRequirements; permit2: Address; proxy: Address; nonce?: bigint; deadline?: bigint },
): Promise<PublicPaymentPayload> {
  const from = wallet.account?.address;
  if (!from) throw new Error("Attach an account to the wallet client first.");
  const nonce = args.nonce ?? BigInt(toHex(crypto.getRandomValues(new Uint8Array(31))));
  const deadline = args.deadline ?? BigInt(Math.floor(Date.now() / 1000) + args.requirements.maxTimeoutSeconds);
  const message = {
    permitted: { token: args.requirements.asset, amount: BigInt(args.requirements.amount) },
    spender: args.proxy,
    nonce,
    deadline,
    witness: { to: args.requirements.payTo },
  };
  const signature = await wallet.signTypedData({
    account: wallet.account!,
    domain: permit2Domain(args.chainId, args.permit2),
    types: permit2WitnessTypes,
    primaryType: "PermitWitnessTransferFrom",
    message,
  });
  const permit2Authorization: Permit2Authorization = {
    from,
    permitted: { token: args.requirements.asset, amount: args.requirements.amount },
    spender: args.proxy,
    nonce: nonce.toString(),
    deadline: deadline.toString(),
    witness: { to: args.requirements.payTo },
  };
  return { x402Version: 2, accepted: args.requirements, payload: { signature, permit2Authorization } };
}
