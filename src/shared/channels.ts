import { parseAbi, type Address, type Hex } from "viem";

/**
 * Pay-per-use channels (release "channels"): the x402 `batch-settlement` scheme on the canonical, ownerless
 * `x402BatchSettlement` contract (CREATE2, same address on every chain; deployed on 4663 and 46630). An agent deposits
 * USDG into a channel once, then signs a cumulative voucher per request; the merchant claims vouchers in batches and
 * sweeps them to its Aphrodel payment address, which forwards them less the merchant fee.
 */
export const BATCH_SETTLEMENT = {
  settlement: "0x4020074e9dF2ce1deE5A9C1b5c3f541D02a10003",
  erc3009Collector: "0x4020806089470a89826cB9fB1f4059150b550004",
  permit2Collector: "0x4020425FAf3B746C082C2f942b4E5159887B0005",
} as const satisfies Record<string, Address>;

export const BATCH_SETTLEMENT_SCHEME = "batch-settlement" as const;

/** Timed withdrawal bounds the contract enforces (seconds). */
export const CHANNEL_WITHDRAW_DELAY = { min: 15 * 60, max: 30 * 24 * 3600 } as const;

export const batchSettlementAbi = parseAbi([
  `struct ChannelConfig { address payer; address payerAuthorizer; address receiver; address receiverAuthorizer; address token; uint40 withdrawDelay; bytes32 salt; }`,
  "function channels(bytes32 channelId) view returns (uint128 balance, uint128 totalClaimed)",
  "function pendingWithdrawals(bytes32 channelId) view returns (uint128 amount, uint40 initiatedAt)",
  "function refundNonce(bytes32 channelId) view returns (uint256)",
  "function receivers(address receiver, address token) view returns (uint128 totalClaimed, uint128 totalSettled)",
  "function getChannelId(ChannelConfig config) view returns (bytes32)",
  "function initiateWithdraw(ChannelConfig config, uint128 amount)",
  "function finalizeWithdraw(ChannelConfig config)",
  "function settle(address receiver, address token)",
]);

/** One channel as the API lists it: opened through Aphrodel's facilitator, with its state read from the contract. */
export interface ChannelView {
  channelId: Hex;
  payer: Address;
  receiver: Address;
  token: Address;
  /** USDG atomic units (6 decimals), from `channels(channelId)`. */
  balance: string;
  totalClaimed: string;
  /** What the payer can still take back: balance less claimed. */
  available: string;
  /** A timed withdrawal in progress (amount and the time it can finish), or null. */
  withdrawal: { amount: string; readyAt: number } | null;
  openedAt: string;
  /** The channel's config, needed to start or finish a timed withdrawal. */
  config: ChannelConfigView;
}

export interface ChannelConfigView {
  payer: Address;
  payerAuthorizer: Address;
  receiver: Address;
  receiverAuthorizer: Address;
  token: Address;
  withdrawDelay: number;
  salt: Hex;
}
