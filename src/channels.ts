/**
 * Pay-per-use channels (release "channels"): an agent pays x402 `batch-settlement` resources from one USDG deposit
 * and a signed cumulative voucher per request, on the canonical x402BatchSettlement contract. The voucher and deposit
 * logic is the x402 reference client (@x402/evm); this module sizes deposits under the operator's limit, funds them
 * from the float within the policy caps, and replays the request with the payment.
 *
 * The payer and the voucher signer are the agent's session signer, so a channel holds what the float already held:
 * the caps bound it the same way. Unclaimed funds come back by a merchant refund or a timed withdrawal the signer
 * starts and finishes (`initiateWithdraw`, then `finalizeWithdraw` after the channel's delay).
 */
import { encodeFunctionData, getAddress, type Account, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { toClientEvmSigner } from "@x402/evm";
import { BatchSettlementEvmScheme, InMemoryClientChannelStorage, type ClientChannelStorage } from "@x402/evm/batch-settlement/client";
import { BATCH_SETTLEMENT, BATCH_SETTLEMENT_SCHEME, batchSettlementAbi, type ChannelConfigView } from "./shared";

/** Default largest deposit into one channel: 1 USDG. */
export const DEFAULT_MAX_CHANNEL_DEPOSIT = 1_000_000n;
/** Smallest deposit Aphrodel's facilitator relays (its smallest payment, 0.01 USDG): smaller ones cost more gas than they carry. */
export const MIN_CHANNEL_DEPOSIT = 10_000n;

export interface ChannelOptions {
  /** Largest deposit the agent puts into one channel, in USDG atomic units (default 1 USDG). */
  maxDeposit?: bigint;
  /** Where channel state is kept between calls (default: in memory; recovered from the chain after a restart). */
  storage?: ClientChannelStorage;
  /** Channel index, to keep separate channels with the same merchant (default 0). */
  salt?: number;
}

/**
 * The deposit to sign: the scheme's suggestion, raised to the facilitator's smallest deposit and held under
 * `maxDeposit`; refused when even the top-up the request needs exceeds `maxDeposit`.
 */
export function channelDeposit(ctx: { depositAmount: string; minimumDepositAmount: string }, maxDeposit: bigint, floor = MIN_CHANNEL_DEPOSIT): string | false {
  const needed = BigInt(ctx.minimumDepositAmount);
  if (needed > maxDeposit) return false;
  let amount = BigInt(ctx.depositAmount);
  if (amount < floor) amount = floor;
  if (amount < needed) amount = needed;
  if (amount > maxDeposit) amount = maxDeposit;
  return amount.toString();
}

type Wallet = WalletClient & { account: Account };

export class ChannelPayer {
  readonly client: x402Client;
  readonly http: x402HTTPClient;
  readonly scheme: BatchSettlementEvmScheme;
  private readonly maxDeposit: bigint;

  constructor(
    readonly wallet: Wallet,
    readonly publicClient: PublicClient,
    readonly network: `eip155:${number}`,
    /** Tokens the agent may hold a channel in: the tokens its policy caps (the float is drawn from those caps). */
    readonly tokens: Address[],
    /** Moves the token into the signer's float before a deposit is sent (AgentClient.ensureFloat). */
    private readonly fund: (token: Address, amount: bigint) => Promise<unknown>,
    opts: ChannelOptions = {},
  ) {
    this.maxDeposit = opts.maxDeposit ?? DEFAULT_MAX_CHANNEL_DEPOSIT;
    const signer = toClientEvmSigner(
      {
        address: wallet.account.address,
        signTypedData: (m) => wallet.signTypedData({ ...(m as object), account: wallet.account } as never),
      },
      publicClient as never,
    );
    this.scheme = new BatchSettlementEvmScheme(signer, {
      storage: opts.storage ?? new InMemoryClientChannelStorage(),
      salt: opts.salt ?? 0,
      depositStrategy: (ctx) => channelDeposit(ctx, this.maxDeposit),
    });
    // USDG is not one of the x402 client's default assets: name the capped tokens, or every offer is refused before signing
    this.client = new x402Client().register(network, this.scheme);
    this.client.setSpendControls({ allowedAssets: tokens.map((asset) => ({ network, asset })) });
    this.http = new x402HTTPClient(this.client);
  }

  private payable = (a: PaymentRequirements) =>
    a.scheme === BATCH_SETTLEMENT_SCHEME && a.network === this.network && this.tokens.some((t) => t.toLowerCase() === a.asset.toLowerCase());

  /** Whether a 402 offers a channel on this network in a token the policy caps. */
  offers(required: PaymentRequired): boolean {
    return required.accepts.some(this.payable);
  }

  /** Pays a 402 the server already answered (`first`) through a channel and replays the request. */
  async pay(url: string, init: RequestInit, first: Response): Promise<Response> {
    let required = this.http.getPaymentRequiredResponse((n) => first.headers.get(n), await first.clone().json().catch(() => undefined));
    for (let attempt = 0; attempt < 2; attempt++) {
      const only: PaymentRequired = { ...required, accepts: required.accepts.filter(this.payable) };
      if (only.accepts.length === 0) return first;
      const payload: PaymentPayload = await this.client.createPaymentPayload(only);
      const inner = payload.payload as { type?: string; deposit?: { amount?: string } };
      if (inner.type === "deposit" && inner.deposit?.amount) await this.fund(getAddress(payload.accepted.asset), BigInt(inner.deposit.amount));
      const headers = new Headers(init.headers);
      for (const [k, v] of Object.entries(this.http.encodePaymentSignatureHeader(payload))) headers.set(k, v);
      const res = await fetch(url, { ...init, headers });
      const requirements = payload.accepted as PaymentRequirements;
      if (res.status === 402) {
        const again = this.http.getPaymentRequiredResponse((n) => res.headers.get(n), await res.clone().json().catch(() => undefined));
        const r = await this.client.handlePaymentResponse({ paymentPayload: payload, requirements, paymentRequired: again });
        if (r?.recovered && attempt === 0) {
          required = again;
          continue; // a corrective 402 resynced the cumulative amount: sign once more
        }
        return res;
      }
      let settleResponse;
      try {
        settleResponse = this.http.getPaymentSettleResponse((n) => res.headers.get(n));
      } catch {
        settleResponse = undefined;
      }
      await this.client.handlePaymentResponse({ paymentPayload: payload, requirements, settleResponse });
      return res;
    }
    throw new Error("The channel payment could not be completed.");
  }

  /** Asks the merchant behind `url` to return what is left in the channel (cooperative refund). */
  refund(url: string, amount?: bigint) {
    return this.scheme.refund(url, amount === undefined ? undefined : ({ amount: amount.toString() } as never));
  }
}

/** Calls the payer (the session signer) sends to take unclaimed funds back without the merchant. */
export const channelCalls = {
  initiateWithdraw: (config: ChannelConfigView, amount: bigint) =>
    encodeFunctionData({ abi: batchSettlementAbi, functionName: "initiateWithdraw", args: [toTuple(config), amount] }),
  finalizeWithdraw: (config: ChannelConfigView) => encodeFunctionData({ abi: batchSettlementAbi, functionName: "finalizeWithdraw", args: [toTuple(config)] }),
};

function toTuple(c: ChannelConfigView) {
  return {
    payer: getAddress(c.payer),
    payerAuthorizer: getAddress(c.payerAuthorizer),
    receiver: getAddress(c.receiver),
    receiverAuthorizer: getAddress(c.receiverAuthorizer),
    token: getAddress(c.token),
    withdrawDelay: c.withdrawDelay,
    salt: c.salt as Hex,
  };
}

/** Sends one of `channelCalls` from the signer to the canonical contract. */
export async function sendChannelCall(wallet: Wallet, data: Hex): Promise<Hex> {
  return wallet.sendTransaction({ to: BATCH_SETTLEMENT.settlement, data, account: wallet.account, chain: wallet.chain ?? null });
}
