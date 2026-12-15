import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aphrodelTabsAbi } from "../shared";
import { chainFor, feeFor, tabsChainInfo, tabsDomain, TABS_CHAINS, type OpenTabMessage, type TabsChainKey, type TabsDomain } from "./core";

export interface TabsClientOptions {
  /** "robinhood" (4663), "robinhood-development" (46630), "local" (31337), or a viem chain. */
  chain: TabsChainKey | Chain;
  /** Keyless or request-priced RPC; defaults to the chain's public endpoint. */
  rpcUrl?: string;
  /** Signs this client's transactions (operator, provider or payer). A hex key or a viem account. */
  account?: Hex | Account;
  /** The AphrodelTabs contract. Always required: it has no fixed address on any chain. */
  tabs: Address;
  /** USDG; defaults to the chain's USDG on 4663 and 46630. Required on a local chain. */
  usdg?: Address;
  /** How often receipts are polled; defaults to 500 ms, 100 ms on a local chain. */
  pollingInterval?: number;
}

export type Caps = { maxPerTab: bigint; maxOpenPerProvider: bigint; maxNewPerDay: bigint; maxTerm: number; allowlistOnly: boolean };

/** Typed reads and writes of the AphrodelTabs contract. Every write is simulated first, then sent and confirmed. */
export class TabsClient {
  readonly publicClient: PublicClient;
  readonly walletClient?: WalletClient;
  readonly account?: Account;
  readonly address: Address;
  readonly usdg: Address;
  readonly chain: Chain;

  constructor(opts: TabsClientOptions) {
    this.chain = typeof opts.chain === "string" ? chainFor(opts.chain, opts.rpcUrl) : opts.chain;
    if (!opts.tabs) throw new Error("AphrodelTabs address missing; pass `tabs`.");
    this.address = opts.tabs;
    const known = typeof opts.chain === "string" ? TABS_CHAINS[opts.chain] : tabsChainInfo(this.chain.id);
    const usdg = opts.usdg ?? known?.usdg;
    if (!usdg) throw new Error("USDG address unknown for this chain; pass `usdg`.");
    this.usdg = usdg;
    const transport = http(opts.rpcUrl ?? this.chain.rpcUrls.default.http[0]);
    const pollingInterval = opts.pollingInterval ?? (this.chain.id === 31337 ? 100 : 500);
    this.publicClient = createPublicClient({ chain: this.chain, transport, pollingInterval }) as PublicClient;
    if (opts.account) {
      this.account = typeof opts.account === "string" ? privateKeyToAccount(opts.account) : opts.account;
      this.walletClient = createWalletClient({ chain: this.chain, transport, account: this.account, pollingInterval });
    }
  }

  get domain(): TabsDomain {
    return tabsDomain(this.chain.id, this.address);
  }

  // ---------------------------------------------------------------- reads

  private read<T>(functionName: string, args: readonly unknown[]): Promise<T> {
    return this.publicClient.readContract({ address: this.address, abi: aphrodelTabsAbi, functionName, args } as never) as Promise<T>;
  }

  checkBond(bondId: bigint) {
    return this.read<{
      operator: Address; agentId: bigint; signer: Address; signerEpoch: number; total: bigint; free: bigint; reserved: bigint;
      pendingWithdraw: bigint; withdrawReadyAt: bigint; caps: Caps; tabsOpened: bigint; tabsPaidInFull: bigint; tabsClaimed: bigint;
      totalPaid: bigint; totalClaimed: bigint; operatorOwnsIdentity: boolean; signerIsAgentWallet: boolean;
    }>("checkBond", [bondId]);
  }

  getBond(bondId: bigint) {
    return this.read<{
      operator: Address; agentId: bigint; signer: Address; signerEpoch: number; total: bigint; reserved: bigint; pendingWithdraw: bigint;
      withdrawReadyAt: bigint; day: bigint; newToday: bigint; caps: Caps; tabsOpened: bigint; tabsPaidInFull: bigint; tabsClaimed: bigint;
      totalPaid: bigint; totalClaimed: bigint;
    }>("getBond", [bondId]);
  }

  getTab(tabId: Hex) {
    return this.read<{ bondId: bigint; provider: Address; signer: Address; max: bigint; paid: bigint; reservation: bigint; dueAt: bigint; status: number }>(
      "getTab",
      [tabId],
    );
  }

  maxNewTabNow(bondId: bigint, provider: Address) {
    return this.read<bigint>("maxNewTabNow", [bondId, provider]);
  }

  free(bondId: bigint) {
    return this.read<bigint>("free", [bondId]);
  }

  feesAccrued() {
    return this.read<bigint>("feesAccrued", []);
  }

  async now(): Promise<number> {
    return Number((await this.publicClient.getBlock()).timestamp);
  }

  usdgBalance(owner: Address) {
    return this.publicClient.readContract({ address: this.usdg, abi: erc20Abi, functionName: "balanceOf", args: [owner] }) as Promise<bigint>;
  }

  // ---------------------------------------------------------------- writes

  private async write(address: Address, abi: unknown, functionName: string, args: readonly unknown[]): Promise<Hex> {
    if (!this.walletClient || !this.account) throw new Error("This client has no account; pass `account` to write.");
    const { request } = await this.publicClient.simulateContract({ address, abi, functionName, args, account: this.account } as never);
    const hash = await this.walletClient.writeContract(request as never);
    const r = await this.publicClient.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${functionName} reverted in ${hash}`);
    return hash;
  }

  private tw(functionName: string, args: readonly unknown[]) {
    return this.write(this.address, aphrodelTabsAbi, functionName, args);
  }

  /** Exact approval only: the spender is always this AphrodelTabs contract. */
  async approveExact(amount: bigint): Promise<Hex | null> {
    if (!this.account) throw new Error("This client has no account; pass `account` to write.");
    const owner = this.account.address;
    const allowance = (await this.publicClient.readContract({
      address: this.usdg,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, this.address],
    })) as bigint;
    if (allowance >= amount) return null;
    return this.write(this.usdg, erc20Abi, "approve", [this.address, amount]);
  }

  async openBond(agentId: bigint, signer: Address, caps: Caps, amount: bigint) {
    if (amount > 0n) await this.approveExact(amount);
    return this.tw("openBond", [agentId, signer, caps, amount]);
  }

  async deposit(bondId: bigint, amount: bigint) {
    await this.approveExact(amount);
    return this.tw("deposit", [bondId, amount]);
  }

  openTab(t: OpenTabMessage, sig: Hex) {
    return this.tw("openTab", [t, sig]);
  }

  /** Pays `amount` plus the floor 0.2% fee from this account; approves exactly amount + fee when short. */
  async pay(tabId: Hex, amount: bigint) {
    await this.approveExact(amount + feeFor(amount));
    return this.tw("pay", [tabId, amount]);
  }

  release(tabId: Hex) {
    return this.tw("release", [tabId]);
  }

  claim(tabId: Hex, cumulative: bigint, receiptSig: Hex) {
    return this.tw("claim", [tabId, cumulative, receiptSig]);
  }

  expire(tabId: Hex) {
    return this.tw("expire", [tabId]);
  }

  requestWithdraw(bondId: bigint, amount: bigint) {
    return this.tw("requestWithdraw", [bondId, amount]);
  }

  cancelWithdraw(bondId: bigint) {
    return this.tw("cancelWithdraw", [bondId]);
  }

  completeWithdraw(bondId: bigint) {
    return this.tw("completeWithdraw", [bondId]);
  }

  setSigner(bondId: bigint, signer: Address) {
    return this.tw("setSigner", [bondId, signer]);
  }

  revokeSigner(bondId: bigint) {
    return this.tw("revokeSigner", [bondId]);
  }

  setCaps(bondId: bigint, caps: Caps) {
    return this.tw("setCaps", [bondId, caps]);
  }

  setAllowed(bondId: bigint, provider: Address, allowed: boolean) {
    return this.tw("setAllowed", [bondId, provider, allowed]);
  }

  /** Moves accrued fees to the contract's immutable treasury; anyone may call it. */
  sweepFees() {
    return this.tw("sweepFees", []);
  }
}
