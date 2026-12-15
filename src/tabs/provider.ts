import { recoverTypedDataAddress, type Address, type Hex } from "viem";
import { TABS_CLAIM_WINDOW_SECONDS, TABS_GRACE_SECONDS, TAB_SCHEME } from "../shared";
import type { TabsClient } from "./client";
import {
  caip2,
  OPEN_TAB_TYPES,
  RECEIPT_TYPES,
  reservationFor,
  tabIdOf,
  type TabMode,
  type TabPaymentPayload,
  type TabRequirements,
  type TabSettlement,
} from "./core";
import { Mutex } from "./mutex";
import type { ProviderStore, ProviderTabRecord } from "./stores";

export interface ProviderTabsOptions {
  /** Reads the chain and signs `openTab`, `release`, `claim` with the provider key (gas only, no funds). */
  client: TabsClient;
  store: ProviderStore;
  mode: TabMode;
  /** Price per request (exact) or the most per request (upto), USDG atomic units. */
  price: bigint;
  /** Suggested tab ceiling and term the provider puts in its 402. */
  ceiling: bigint;
  termSeconds: number;
  /** A tab is not used within this many seconds of its due time. Default 3,600. */
  marginSeconds?: number;
  /** Invoices start this many seconds before the due time. Default 21,600. */
  invoiceLeadSeconds?: number;
  /** Called once per tab when its invoice starts. */
  onInvoice?: (r: ProviderTabRecord) => void;
  /** Called when a claim still fails in the last 24 hours of its claim window, and when a window closes while owed. */
  onAlert?: (r: ProviderTabRecord, message: string) => void;
}

export type AcceptResult = { ok: true; tabId: Hex; cumulative: bigint; transaction: Hex | "" } | { ok: false; error: string };

/**
 * What one keeper pass did to a tab. `failed`: a read or a transaction threw; the tab stays open and is tried again on the
 * next pass. `lapsed`: the claim window closed while the tab was still owed, so the receipt can no longer be claimed.
 * `alert`: `onAlert` was called for the tab (a claim still failing in the window's last 24 hours, or a lapse).
 */
export type KeeperAction = { tabId: Hex; action: "released" | "claimed" | "closed" | "failed" | "lapsed" | "alert"; detail?: string };

const big = (s: string) => BigInt(s);

/**
 * The provider side. Nothing is served on credit without a stored receipt; the receipt is stored and flushed before the
 * response is produced. On the first request the tab is registered on chain before serving.
 */
export class ProviderTabs {
  readonly address: Address;
  private lock = new Mutex();
  private margin: number;
  private invoiceLead: number;
  private invoiced = new Set<string>();

  constructor(private o: ProviderTabsOptions) {
    if (!o.client.account) throw new Error("The provider client needs the provider account.");
    this.address = o.client.account.address;
    this.margin = o.marginSeconds ?? 3_600;
    this.invoiceLead = o.invoiceLeadSeconds ?? 21_600;
  }

  get mode() {
    return this.o.mode;
  }

  get store() {
    return this.o.store;
  }

  /** The tab entry of this provider's `accepts`. */
  requirements(): TabRequirements {
    return {
      scheme: TAB_SCHEME,
      network: caip2(this.o.client.chain.id),
      amount: this.o.price.toString(),
      asset: this.o.client.usdg,
      payTo: this.address,
      maxTimeoutSeconds: 60,
      extra: {
        contract: this.o.client.address,
        mode: this.o.mode,
        ceiling: this.o.ceiling.toString(),
        term: this.o.termSeconds,
        minFree: reservationFor(this.o.ceiling).toString(),
      },
    };
  }

  /** Checks a payment, in order; serialized so two requests on one tab cannot both pass on the same receipt. */
  accept(p: TabPaymentPayload): Promise<AcceptResult> {
    return this.lock.run(() => this.acceptInner(p));
  }

  private async acceptInner(p: TabPaymentPayload): Promise<AcceptResult> {
    const fail = (error: string): AcceptResult => ({ ok: false, error });
    if (p?.x402Version !== 2 || p.accepted?.scheme !== TAB_SCHEME) return fail("unsupported_scheme");
    if (p.accepted.payTo?.toLowerCase() !== this.address.toLowerCase()) return fail("wrong_pay_to");
    if (p.accepted.extra?.contract?.toLowerCase() !== this.o.client.address.toLowerCase()) return fail("wrong_contract");
    const domain = this.o.client.domain;
    const now = await this.o.client.now();
    const body = p.payload;

    if (body.kind === "receipt") {
      const r = await this.o.store.get(body.tabId);
      if (!r || r.status !== "open") return fail("unknown_tab");
      const cumulative = big(body.cumulative);
      // 1. signature from tab.signer
      const signer = await recoverTypedDataAddress({
        domain,
        types: RECEIPT_TYPES,
        primaryType: "Receipt",
        message: { tabId: body.tabId, cumulative },
        signature: body.receiptSig,
      }).catch(() => null);
      if (!signer || signer.toLowerCase() !== r.signer.toLowerCase()) return fail("bad_signature");
      // 2. tab usable
      if (now >= r.dueAt - this.margin) return fail("tab_closing");
      // 3. amount
      const floor = this.o.mode === "exact" ? big(r.cumulative) + this.o.price : big(r.consumed) + this.o.price;
      if (cumulative < floor) return fail("amount_too_low");
      if (cumulative > big(r.max)) return fail("above_ceiling");
      // 4. durable write before the response
      await this.o.store.put({
        ...r,
        cumulative: body.cumulative,
        receiptSig: body.receiptSig,
        consumed: this.o.mode === "exact" ? body.cumulative : r.consumed,
      });
      return { ok: true, tabId: body.tabId, cumulative, transaction: "" };
    }

    if (body.kind !== "open") return fail("unsupported_payload");
    const w = body.openTab;
    const t = {
      bondId: big(w.bondId),
      provider: w.provider,
      max: big(w.max),
      dueAt: big(w.dueAt),
      nonce: big(w.nonce),
      signerEpoch: Number(w.signerEpoch),
      deadline: big(w.deadline),
    };
    const tabId = tabIdOf(t.bondId, t.nonce);
    if (t.provider.toLowerCase() !== this.address.toLowerCase()) return fail("wrong_provider");
    if (body.receipt.tabId.toLowerCase() !== tabId.toLowerCase()) return fail("receipt_tab_mismatch");
    if (await this.o.store.get(tabId)) return fail("nonce_used");
    // 5. verify the tab off chain against the bond's current signer and epoch
    const bond = await this.o.client.checkBond(t.bondId).catch(() => null);
    if (!bond) return fail("bond_not_found");
    if (t.signerEpoch !== Number(bond.signerEpoch)) return fail("wrong_epoch");
    const openSigner = await recoverTypedDataAddress({ domain, types: OPEN_TAB_TYPES, primaryType: "OpenTab", message: t, signature: body.openSig }).catch(
      () => null,
    );
    if (!openSigner || openSigner.toLowerCase() !== bond.signer.toLowerCase()) return fail("bad_signature");
    const cumulative = big(body.receipt.cumulative);
    const rSigner = await recoverTypedDataAddress({
      domain,
      types: RECEIPT_TYPES,
      primaryType: "Receipt",
      message: { tabId, cumulative },
      signature: body.receiptSig,
    }).catch(() => null);
    if (!rSigner || rSigner.toLowerCase() !== bond.signer.toLowerCase()) return fail("bad_signature");
    if (Number(t.dueAt) - now <= this.margin) return fail("term_too_short");
    if (cumulative < this.o.price) return fail("amount_too_low");
    if (cumulative > t.max) return fail("above_ceiling");
    const room = await this.o.client.maxNewTabNow(t.bondId, this.address);
    if (room < t.max || bond.free < reservationFor(t.max)) return fail("insufficient_bond");

    const record: ProviderTabRecord = {
      tabId,
      bondId: w.bondId,
      signer: bond.signer,
      max: w.max,
      dueAt: Number(t.dueAt),
      cumulative: body.receipt.cumulative,
      receiptSig: body.receiptSig,
      consumed: this.o.mode === "exact" ? body.receipt.cumulative : "0",
      paid: "0",
      status: "pending",
    };
    await this.o.store.put(record); // the receipt is held before the registration goes out
    try {
      const transaction = await this.o.client.openTab(t, body.openSig);
      await this.o.store.put({ ...record, status: "open" });
      return { ok: true, tabId, cumulative, transaction };
    } catch {
      await this.o.store.delete(tabId);
      return fail("register_failed");
    }
  }

  /** Upto mode: bill the actual cost of the request just served; never above the stored receipt. */
  async bill(tabId: Hex, actual: bigint): Promise<void> {
    await this.lock.run(async () => {
      const r = await this.o.store.get(tabId);
      if (!r) return;
      const consumed = big(r.consumed) + actual;
      const capped = consumed > big(r.cumulative) ? big(r.cumulative) : consumed;
      await this.o.store.put({ ...r, consumed: capped.toString() });
    });
  }

  /** The PAYMENT-RESPONSE for a served request, with an invoice once the due time is near. */
  async settlement(tabId: Hex, transaction: Hex | "", payer: Address | "" = ""): Promise<TabSettlement> {
    const r = await this.o.store.get(tabId);
    const now = await this.o.client.now();
    const base = { success: true, transaction, network: caip2(this.o.client.chain.id), payer };
    if (!r) return base;
    const due = big(r.consumed) - big(r.paid);
    const invoice = now >= r.dueAt - this.invoiceLead && due > 0n ? { amountDue: due.toString(), dueAt: r.dueAt } : undefined;
    if (invoice && !this.invoiced.has(tabId)) {
      this.invoiced.add(tabId);
      this.o.onInvoice?.(r);
    }
    return { ...base, extra: { tabId, accepted: r.cumulative, consumed: r.consumed, paid: r.paid, ...(invoice ? { invoice } : {}) } };
  }

  /**
   * One pass of the provider keeper: syncs payments, releases paid tabs early, claims owed ones after the grace. Each
   * tab is handled on its own: an RPC error or a reverted transaction on one tab is reported as `failed` and never stops
   * the others.
   */
  async keeperTick(): Promise<KeeperAction[]> {
    const now = await this.o.client.now();
    const out: KeeperAction[] = [];
    for (const r of await this.o.store.listOpen()) {
      try {
        out.push(...(await this.tickTab(r, now)));
      } catch (e) {
        const detail = e instanceof Error ? e.message.split("\n")[0]!.slice(0, 300) : String(e);
        out.push({ tabId: r.tabId, action: "failed", detail });
        // a claim still failing near the end of its window loses the receipt: tell the provider while it can act
        const opens = r.dueAt + TABS_GRACE_SECONDS;
        const owed = big(r.consumed) > big(r.paid);
        if (owed && now >= opens && opens + TABS_CLAIM_WINDOW_SECONDS - now < 86_400) {
          this.alert(r, `The claim keeps failing with less than 24 hours of the claim window left: ${detail}`);
          out.push({ tabId: r.tabId, action: "alert", detail });
        }
      }
    }
    return out;
  }

  private alert(r: ProviderTabRecord, message: string): void {
    try {
      this.o.onAlert?.(r, message);
    } catch {
      // an alert hook that throws must not stop the keeper
    }
  }

  private async tickTab(r: ProviderTabRecord, now: number): Promise<KeeperAction[]> {
    const tab = await this.o.client.getTab(r.tabId);
    const synced = { ...r, paid: tab.paid.toString() };
    if (tab.status !== 1) {
      await this.o.store.put({ ...synced, status: "closed" });
      return [{ tabId: r.tabId, action: "closed" }];
    }
    await this.o.store.put(synced);
    const consumed = big(r.consumed);
    const owed = consumed > tab.paid;
    // 1. paid what was used: release early, freeing the operator's collateral
    if (!owed && consumed > 0n) {
      await this.o.client.release(r.tabId);
      await this.o.store.put({ ...synced, status: "closed" });
      return [{ tabId: r.tabId, action: "released" }];
    }
    const opens = r.dueAt + TABS_GRACE_SECONDS;
    if (now < opens) return [];
    // 2. at dueAt + grace: claim with the latest receipt when owed, otherwise release
    if (!owed) {
      await this.o.client.release(r.tabId);
      await this.o.store.put({ ...synced, status: "closed" });
      return [{ tabId: r.tabId, action: "released" }];
    }
    if (now < opens + TABS_CLAIM_WINDOW_SECONDS) {
      await this.o.client.claim(r.tabId, big(r.cumulative), r.receiptSig);
      await this.o.store.put({ ...synced, status: "closed" });
      return [{ tabId: r.tabId, action: "claimed", detail: r.cumulative }];
    }
    // 3. the claim window closed while still owed: the receipt can no longer be claimed; anyone may expire the tab
    const due = (consumed - tab.paid).toString();
    await this.o.store.put({ ...synced, status: "closed" });
    this.alert(synced, `The claim window closed with ${due} USDG units still owed; the receipt can no longer be claimed.`);
    return [
      { tabId: r.tabId, action: "lapsed", detail: due },
      { tabId: r.tabId, action: "alert", detail: due },
    ];
  }
}
