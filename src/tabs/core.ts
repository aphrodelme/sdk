import { defineChain, encodeAbiParameters, hashTypedData, keccak256, type Address, type Chain, type Hex } from "viem";
import { caip2, TABS_FEE_BPS, TABS_PENALTY_BPS, TAB_SCHEME } from "../shared";

/**
 * The pieces of AphrodelTabs the SDK shares between the client, the agent and the provider: chains, fee and
 * reservation math, the EIP-712 types and the x402 wire format of a tab payment. Every value here mirrors
 * contracts/src/tabs/AphrodelTabs.sol; the contract is the source of truth.
 */

// ---------------------------------------------------------------- chains

export type TabsChainKey = "robinhood" | "robinhood-development" | "local";

export interface TabsChainInfo {
  key: TabsChainKey;
  chainId: number;
  /** The name a wallet shows. */
  name: string;
  /** Keyless public endpoint. */
  publicRpc: string;
  explorer: string | null;
  /** USDG (6 decimals); null on a local chain, where the caller passes the token it deployed. */
  usdg: Address | null;
  /** ERC-8004 identity registry; null on a local chain. */
  identity: Address | null;
}

/** AphrodelTabs has no fixed address on any chain: every client takes it as an option. */
export const TABS_CHAINS: Record<TabsChainKey, TabsChainInfo> = {
  robinhood: {
    key: "robinhood",
    chainId: 4663,
    name: "Robinhood Chain",
    publicRpc: "https://rpc.mainnet.chain.robinhood.com",
    explorer: "https://robinhoodchain.blockscout.com",
    usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    identity: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  },
  "robinhood-development": {
    key: "robinhood-development",
    chainId: 46630,
    name: "Robinhood Chain development network",
    publicRpc: "https://rpc.testnet.chain.robinhood.com",
    explorer: "https://explorer.testnet.chain.robinhood.com",
    usdg: "0x9837f5ff9e3a7c095500ec79e3b925e3c4d47b05",
    identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  },
  local: {
    key: "local",
    chainId: 31337,
    name: "Local chain",
    publicRpc: "http://127.0.0.1:8545",
    explorer: null,
    usdg: null,
    identity: null,
  },
};

/** The entry of a chain id, when it is one of the known chains. */
export function tabsChainInfo(chainId: number): TabsChainInfo | undefined {
  return Object.values(TABS_CHAINS).find((c) => c.chainId === chainId);
}

/** A viem chain for a known key; `rpcUrl` replaces the public endpoint. */
export function chainFor(key: TabsChainKey, rpcUrl?: string): Chain {
  const d = TABS_CHAINS[key];
  if (!d) throw new Error(`Unknown chain "${key}": use robinhood, robinhood-development or local.`);
  return defineChain({
    id: d.chainId,
    name: d.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl ?? d.publicRpc] } },
    ...(d.explorer ? { blockExplorers: { default: { name: "Blockscout", url: d.explorer } } } : {}),
  });
}

/** CAIP-2 id of a chain (eip155:4663). */
export { caip2 };

// ---------------------------------------------------------------- math

export const BPS = 10_000n;

/** Fee the payer adds on top of a payment: floor(amount * 20 / 10,000), as `pay` charges it. */
export function feeFor(amount: bigint): bigint {
  return (amount * TABS_FEE_BPS) / BPS;
}

/** Reservation for an exposure: x plus a 1% penalty rounded up (the contract's `_r`). */
export function reservationFor(x: bigint): bigint {
  return x + (x * TABS_PENALTY_BPS + BPS - 1n) / BPS;
}

/** Payout of a claim for `due` units: due plus 1% rounded up. */
export const payoutFor = reservationFor;

// ---------------------------------------------------------------- EIP-712

export const OPEN_TAB_TYPES = {
  OpenTab: [
    { name: "bondId", type: "uint256" },
    { name: "provider", type: "address" },
    { name: "max", type: "uint128" },
    { name: "dueAt", type: "uint64" },
    { name: "nonce", type: "uint256" },
    { name: "signerEpoch", type: "uint32" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export const RECEIPT_TYPES = {
  Receipt: [
    { name: "tabId", type: "bytes32" },
    { name: "cumulative", type: "uint128" },
  ],
} as const;

export interface OpenTabMessage {
  bondId: bigint;
  provider: Address;
  max: bigint;
  dueAt: bigint;
  nonce: bigint;
  signerEpoch: number;
  deadline: bigint;
}

export const TABS_DOMAIN_NAME = "Aphrodel Tabs" as const;
export const TABS_DOMAIN_VERSION = "1" as const;

export interface TabsDomain {
  name: typeof TABS_DOMAIN_NAME;
  version: typeof TABS_DOMAIN_VERSION;
  chainId: number;
  verifyingContract: Address;
}

export function tabsDomain(chainId: number, verifyingContract: Address): TabsDomain {
  return { name: TABS_DOMAIN_NAME, version: TABS_DOMAIN_VERSION, chainId, verifyingContract };
}

/** tabId = keccak256(abi.encode(bondId, nonce)), as the contract's `tabId`. */
export function tabIdOf(bondId: bigint, nonce: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [bondId, nonce]));
}

/** Equals the contract's `hashOpenTab`. */
export function hashOpenTab(domain: TabsDomain, t: OpenTabMessage): Hex {
  return hashTypedData({ domain, types: OPEN_TAB_TYPES, primaryType: "OpenTab", message: t });
}

/** Equals the contract's `hashReceipt`. */
export function hashReceipt(domain: TabsDomain, tabId: Hex, cumulative: bigint): Hex {
  return hashTypedData({ domain, types: RECEIPT_TYPES, primaryType: "Receipt", message: { tabId, cumulative } });
}

// ---------------------------------------------------------------- x402 wire format

/** The same objects carried in MCP `_meta`. */
export const TAB_MCP_META = {
  required: `${TAB_SCHEME}/required`,
  payment: `${TAB_SCHEME}/payment`,
  response: `${TAB_SCHEME}/response`,
} as const;

export type TabMode = "exact" | "upto";

/** The tab entry of a 402 `accepts`. Amounts are decimal strings in USDG atomic units. */
export interface TabRequirements {
  scheme: typeof TAB_SCHEME;
  /** CAIP-2, eip155:4663. */
  network: string;
  /** Price per request (exact) or the most per request (upto). */
  amount: string;
  asset: Address;
  payTo: Address;
  maxTimeoutSeconds: number;
  extra: {
    contract: Address;
    mode: TabMode;
    ceiling: string;
    term: number;
    minFree: string;
  };
}

export interface TabResource {
  url: string;
  description: string;
  mimeType: string;
}

/** The 402 body: the tab entry next to whatever else the provider accepts. */
export interface TabPaymentRequired {
  x402Version: 2;
  error: string;
  resource: TabResource;
  accepts: (TabRequirements | ({ scheme: string } & Record<string, unknown>))[];
}

export interface OpenTabWire {
  bondId: string;
  provider: Address;
  max: string;
  dueAt: string;
  nonce: string;
  signerEpoch: number;
  deadline: string;
}

export type TabPayloadBody =
  | { kind: "open"; bondId: string; openTab: OpenTabWire; openSig: Hex; receipt: { tabId: Hex; cumulative: string }; receiptSig: Hex }
  | { kind: "receipt"; tabId: Hex; cumulative: string; receiptSig: Hex };

/** The PAYMENT-SIGNATURE body of a tab payment. */
export interface TabPaymentPayload {
  x402Version: 2;
  accepted: TabRequirements;
  payload: TabPayloadBody;
}

export interface TabInvoice {
  amountDue: string;
  dueAt: number;
}

/** The PAYMENT-RESPONSE body of a request served on a tab. */
export interface TabSettlement {
  success: boolean;
  transaction: Hex | "";
  network: string;
  payer: Address | "";
  errorReason?: string;
  extra?: { tabId: Hex; accepted: string; consumed: string; paid: string; invoice?: TabInvoice };
}

// ---------------------------------------------------------------- errors

export interface TabErrorContext {
  id?: string | number;
  free?: string;
  date?: string;
  remaining?: string;
}

type Msg = (c: TabErrorContext) => string;

/** Messages for the named errors of AphrodelTabs. Context values fill the braces. */
export const TAB_ERROR_MESSAGES: Record<string, Msg> = {
  NotOperator: () => "Only this bond's operator can do that. Connect the operator wallet.",
  NotIdentityOwner: (c) => `This wallet does not own Agent #${c.id ?? ""}. Connect the wallet that owns it.`,
  BondNotFound: (c) => `There is no bond #${c.id ?? ""}.`,
  TabNotOpen: () => "This tab is already closed.",
  ZeroAmount: () => "Enter an amount above zero.",
  InsufficientFree: (c) => `The bond has ${c.free ?? "less"} USDG of free collateral.`,
  WithdrawPending: () => "A withdrawal is already waiting. Complete or cancel it first.",
  NoWithdraw: () => "There is no withdrawal to complete.",
  CooldownActive: (c) => `This withdrawal is ready on ${c.date ?? "its ready time"}.`,
  BadCaps: () =>
    "Check the caps: the largest tab must be above zero and no larger than the other two limits, and the term between 1 hour and 90 days.",
  ZeroAddress: () => "Enter a valid address.",
  TooEarly: (c) => `This tab can be closed from ${c.date ?? "the end of its claim window"}.`,
  FeeOnTransfer: () => "The transfer arrived short. Try again.",
  OverCeiling: (c) => `The most this tab takes is ${c.remaining ?? "its remaining amount"} USDG.`,
  NotProvider: () => "Only the provider named in the tab can do that.",
  NotAllowed: () => "This bond opens tabs only with providers on its list.",
  OverTabCap: () => "The tab is larger than this bond's largest tab.",
  OverProviderCap: () => "This bond has reached its open limit with this provider.",
  OverDailyCap: () => "This bond has reached today's limit for new tabs. It resets at 00:00 UTC.",
  BadDueAt: () => "The due time must be in the future and within the bond's longest term.",
  SignerRevoked: () => "This bond has no active signer.",
  WrongEpoch: () => "The tab was signed before the bond's signer changed. Sign it again.",
  BadSignature: () => "The signature does not match the bond's signer.",
  SignatureExpired: () => "The signed tab has passed its deadline. Sign it again.",
  NonceUsed: () => "This tab was registered already.",
  TooLate: () => "The claim window for this tab has closed.",
  NothingDue: () => "Nothing is due on this tab beyond what was paid.",
  NoFees: () => "There is nothing to sweep yet.",
};

/** The message for a contract error name, or null when the name is not one of AphrodelTabs' errors. */
export function tabErrorMessage(name: string, ctx: TabErrorContext = {}): string | null {
  const m = TAB_ERROR_MESSAGES[name];
  return m ? m(ctx) : null;
}
