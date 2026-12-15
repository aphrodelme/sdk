import { hexToBigInt, toHex, type Account, type Address, type Hex, type LocalAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TAB_SCHEME } from "../shared";
import type { TabsClient } from "./client";
import { OPEN_TAB_TYPES, RECEIPT_TYPES, tabIdOf, type TabPaymentPayload, type TabRequirements, type TabSettlement } from "./core";
import { Mutex } from "./mutex";
import type { AgentStore, AgentTabRecord } from "./stores";

export interface AgentLimits {
  /** The largest ceiling the agent signs for one provider. */
  maxCeilingPerProvider: bigint;
  /** The most the agent keeps open across providers at once. */
  maxOpenCeilings: bigint;
  /** The most it authorizes for one request. */
  maxPricePerRequest: bigint;
  /** When set, tabs open only with these providers. */
  allowlist?: Address[];
}

export interface AgentTabsOptions {
  /** Reads the chain; its account (the operator's or the agent's wallet) is the payer for `pay`. */
  client: TabsClient;
  bondId: bigint;
  /** The agent signer key; it stays on this machine. */
  signer: Hex | LocalAccount;
  store: AgentStore;
  limits: AgentLimits;
  /** Pay on an invoice and shortly before the due time. Default true. */
  autoPay?: boolean;
  /** A tab is not used within this many seconds of its due time. Default 3,600. */
  marginSeconds?: number;
  /** Auto-pay this many seconds before the due time. Default 7,200. */
  payLeadSeconds?: number;
}

export class AgentLimitError extends Error {}

const random256 = () => hexToBigInt(toHex(crypto.getRandomValues(new Uint8Array(32))));

/**
 * The agent side: opens a tab on a provider's first request, then signs one cumulative receipt per request. The highest
 * cumulative is stored before the signature leaves, so after a crash it never signs lower.
 */
export class AgentTabs {
  readonly signer: LocalAccount;
  private lock = new Mutex();
  private margin: number;
  private payLead: number;

  constructor(private o: AgentTabsOptions) {
    this.signer = typeof o.signer === "string" ? privateKeyToAccount(o.signer) : o.signer;
    this.margin = o.marginSeconds ?? 3_600;
    this.payLead = o.payLeadSeconds ?? 7_200;
  }

  get bondId() {
    return this.o.bondId;
  }

  /** The PAYMENT-SIGNATURE payload for one request under these requirements. */
  async payment(req: TabRequirements): Promise<TabPaymentPayload> {
    if (req.scheme !== TAB_SCHEME) throw new AgentLimitError("Not a tab requirement.");
    if (req.extra.contract.toLowerCase() !== this.o.client.address.toLowerCase()) throw new AgentLimitError("Unknown tabs contract.");
    const price = BigInt(req.amount);
    if (price > this.o.limits.maxPricePerRequest) throw new AgentLimitError("Price above the agent limit.");
    return this.lock.run(async () => {
      const now = await this.o.client.now();
      const usable = (await this.o.store.list()).find(
        (r) =>
          r.state === "open" &&
          r.provider.toLowerCase() === req.payTo.toLowerCase() &&
          r.bondId === this.o.bondId.toString() &&
          now < r.dueAt - this.margin &&
          (req.extra.mode === "upto" ? BigInt(r.consumed ?? "0") : BigInt(r.highest)) + price <= BigInt(r.max),
      );
      if (usable) return this.receipt(req, usable, price);
      return this.open(req, price, now);
    });
  }

  private async receipt(req: TabRequirements, r: AgentTabRecord, price: bigint): Promise<TabPaymentPayload> {
    // exact: one more price on top of everything signed. upto: what the provider billed so far plus the most for this
    // request, so the signed total runs at most one request ahead of the bill; never below what was signed.
    const highest = BigInt(r.highest);
    const consumed = BigInt(r.consumed ?? "0");
    const cumulative = req.extra.mode === "upto" ? (consumed + price > highest ? consumed + price : highest) : highest + price;
    await this.o.store.put({ ...r, highest: cumulative.toString() }); // stored before it is signed and sent
    const receiptSig = await this.signReceipt(r.tabId, cumulative);
    return { x402Version: 2, accepted: req, payload: { kind: "receipt", tabId: r.tabId, cumulative: cumulative.toString(), receiptSig } };
  }

  private async open(req: TabRequirements, price: bigint, now: number): Promise<TabPaymentPayload> {
    const ceiling = BigInt(req.extra.ceiling);
    const lim = this.o.limits;
    if (lim.allowlist && !lim.allowlist.some((a) => a.toLowerCase() === req.payTo.toLowerCase())) {
      throw new AgentLimitError("Provider not on the agent allowlist.");
    }
    if (ceiling > lim.maxCeilingPerProvider) throw new AgentLimitError("Ceiling above the agent limit.");
    if (ceiling < price) throw new AgentLimitError("Ceiling below the price.");
    const open = (await this.o.store.list()).filter((r) => r.state !== "closed" && r.dueAt > now);
    const openSum = open.reduce((s, r) => s + BigInt(r.max) - BigInt(r.paid), 0n);
    if (openSum + ceiling > lim.maxOpenCeilings) throw new AgentLimitError("Open ceilings above the agent limit.");

    const bond = await this.o.client.getBond(this.o.bondId);
    const nonce = random256(); // fresh 256-bit nonce per tab
    const t = {
      bondId: this.o.bondId,
      provider: req.payTo,
      max: ceiling,
      dueAt: BigInt(now + req.extra.term),
      nonce,
      signerEpoch: bond.signerEpoch,
      deadline: BigInt(now + 600),
    };
    const tabId = tabIdOf(this.o.bondId, nonce);
    await this.o.store.put({
      tabId,
      provider: req.payTo,
      bondId: this.o.bondId.toString(),
      max: ceiling.toString(),
      dueAt: Number(t.dueAt),
      nonce: nonce.toString(),
      highest: price.toString(),
      paid: "0",
      state: "pending",
    });
    const openSig = await this.signer.signTypedData({ domain: this.o.client.domain, types: OPEN_TAB_TYPES, primaryType: "OpenTab", message: t });
    const receiptSig = await this.signReceipt(tabId, price);
    return {
      x402Version: 2,
      accepted: req,
      payload: {
        kind: "open",
        bondId: this.o.bondId.toString(),
        openTab: {
          bondId: t.bondId.toString(),
          provider: t.provider,
          max: t.max.toString(),
          dueAt: t.dueAt.toString(),
          nonce: t.nonce.toString(),
          signerEpoch: t.signerEpoch,
          deadline: t.deadline.toString(),
        },
        openSig,
        receipt: { tabId, cumulative: price.toString() },
        receiptSig,
      },
    };
  }

  private signReceipt(tabId: Hex, cumulative: bigint) {
    return this.signer.signTypedData({ domain: this.o.client.domain, types: RECEIPT_TYPES, primaryType: "Receipt", message: { tabId, cumulative } });
  }

  /** Reads the provider's PAYMENT-RESPONSE: confirms or drops a pending tab, follows `paid`, pays an invoice. */
  async onSettlement(payment: TabPaymentPayload, s: TabSettlement): Promise<Hex | null> {
    const tabId = payment.payload.kind === "open" ? payment.payload.receipt.tabId : payment.payload.tabId;
    const r = await this.o.store.get(tabId);
    if (!r) return null;
    if (!s.success) {
      // a refused open, or a tab the provider has closed: the next request opens a new tab
      await this.o.store.put({ ...r, state: "closed" });
      return null;
    }
    const next: AgentTabRecord = { ...r, state: r.state === "pending" ? "open" : r.state };
    if (s.extra?.paid && BigInt(s.extra.paid) > BigInt(next.paid)) next.paid = s.extra.paid;
    if (s.extra?.consumed) {
      // a reported bill above what this agent signed is ignored
      const c = BigInt(s.extra.consumed);
      if (c <= BigInt(next.highest)) next.consumed = s.extra.consumed;
    }
    await this.o.store.put(next);
    if (s.extra?.invoice && (this.o.autoPay ?? true)) {
      return this.payCapped(next, BigInt(s.extra.invoice.amountDue));
    }
    return null;
  }

  /** Auto-pay: tabs within `payLeadSeconds` of their due time with anything signed and unpaid. */
  async payDue(): Promise<Hex[]> {
    const now = await this.o.client.now();
    const out: Hex[] = [];
    for (const r of await this.o.store.list()) {
      if (r.state !== "open" || now < r.dueAt - this.payLead) continue;
      const h = await this.payCapped(r, BigInt(r.highest) - BigInt(r.paid));
      if (h) out.push(h);
    }
    return out;
  }

  /** Pays at most what this agent signed minus what was paid, read fresh from the chain. */
  private async payCapped(r: AgentTabRecord, wanted: bigint): Promise<Hex | null> {
    const tab = await this.o.client.getTab(r.tabId);
    if (tab.status !== 1) {
      await this.o.store.put({ ...r, state: "closed", paid: tab.paid.toString() });
      return null;
    }
    const cap = BigInt(r.highest) - tab.paid;
    const amount = wanted < cap ? wanted : cap;
    if (amount <= 0n) return null;
    const hash = await this.o.client.pay(r.tabId, amount);
    await this.o.store.put({ ...r, paid: (tab.paid + amount).toString(), state: tab.paid + amount === tab.max ? "closed" : r.state });
    return hash;
  }

  /** The payer account, for callers that need it. */
  get payer(): Account | undefined {
    return this.o.client.account;
  }
}
