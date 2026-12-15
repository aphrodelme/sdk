import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { concat, encodeAbiParameters, hashTypedData, keccak256, toBytes, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  AgentLimitError,
  AgentTabs,
  chainFor,
  FileAgentStore,
  feeFor,
  hashOpenTab,
  hashReceipt,
  MemoryAgentStore,
  MemoryProviderStore,
  parseTerm,
  parseUsdg,
  ProviderTabs,
  providerStoreFrom,
  reservationFor,
  SqliteProviderStore,
  TAB_MCP_META,
  TAB_SCHEME,
  tabErrorMessage,
  tabIdOf,
  TabsClient,
  tabsDomain,
  type AgentLimits,
  type OpenTabMessage,
  type ProviderTabRecord,
  type TabPaymentPayload,
} from "../src/tabs/index";

// Unit tests of `@aphrodel/sdk/tabs` with no chain: hashes are checked against digests built by hand from the
// contract's typehash strings, and the agent and provider run against a TabsClient whose chain calls are stubbed.

const TABS = "0x7777777777777777777777777777777777777777" as Address;
const USDG_4663 = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const USDG_46630 = "0x9837f5ff9e3a7c095500ec79e3b925e3c4d47b05";
const OPEN_TAB_TYPEHASH = keccak256(
  toBytes("OpenTab(uint256 bondId,address provider,uint128 max,uint64 dueAt,uint256 nonce,uint32 signerEpoch,uint64 deadline)"),
);
const RECEIPT_TYPEHASH = keccak256(toBytes("Receipt(bytes32 tabId,uint128 cumulative)"));
const DOMAIN_TYPEHASH = keccak256(toBytes("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"));

/** The digest OpenZeppelin's `_hashTypedDataV4` gives for "Aphrodel Tabs" version "1", built from raw abi encodings. */
function contractDigest(chainId: number, structHash: Hex): Hex {
  const separator = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
      [DOMAIN_TYPEHASH, keccak256(toBytes("Aphrodel Tabs")), keccak256(toBytes("1")), BigInt(chainId), TABS],
    ),
  );
  return keccak256(concat(["0x1901", separator, structHash]));
}

const OPEN_TAB_FIELDS = [
  { name: "bondId", type: "uint256" },
  { name: "provider", type: "address" },
  { name: "max", type: "uint128" },
  { name: "dueAt", type: "uint64" },
  { name: "nonce", type: "uint256" },
  { name: "signerEpoch", type: "uint32" },
  { name: "deadline", type: "uint64" },
] as const;

/** hashTypedData over the OpenTab type written out here, under a domain of the given name. */
const openTabDigest = (name: string, chainId: number, t: OpenTabMessage) =>
  hashTypedData({ domain: { name, version: "1", chainId, verifyingContract: TABS }, types: { OpenTab: OPEN_TAB_FIELDS }, primaryType: "OpenTab", message: t });

const sampleTab = (provider: Address): OpenTabMessage => ({
  bondId: 42n,
  provider,
  max: 50_000_000n,
  dueAt: 1_800_000_000n,
  nonce: 2n ** 255n + 12_345n,
  signerEpoch: 3,
  deadline: 1_799_000_600n,
});

describe("tab ids and EIP-712 hashes", () => {
  it("tabIdOf equals keccak256(abi.encode(bondId, nonce))", () => {
    for (const [bondId, nonce] of [
      [1n, 1n],
      [42n, 2n ** 255n + 7n],
      [2n ** 256n - 1n, 0n],
    ] as const) {
      const want = keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [bondId, nonce]));
      expect(tabIdOf(bondId, nonce)).toBe(want);
    }
    expect(tabIdOf(1n, 2n)).not.toBe(tabIdOf(2n, 1n));
  });

  it("hashOpenTab uses the domain Aphrodel Tabs, version 1", () => {
    const provider = privateKeyToAccount(generatePrivateKey()).address;
    const t = sampleTab(provider);
    for (const chainId of [4663, 46630]) {
      const domain = tabsDomain(chainId, TABS);
      expect(domain).toEqual({ name: "Aphrodel Tabs", version: "1", chainId, verifyingContract: TABS });
      const viaViem = openTabDigest("Aphrodel Tabs", chainId, t);
      const structHash = keccak256(
        encodeAbiParameters(
          [
            { type: "bytes32" },
            { type: "uint256" },
            { type: "address" },
            { type: "uint128" },
            { type: "uint64" },
            { type: "uint256" },
            { type: "uint32" },
            { type: "uint64" },
          ],
          [OPEN_TAB_TYPEHASH, t.bondId, t.provider, t.max, t.dueAt, t.nonce, t.signerEpoch, t.deadline],
        ),
      );
      expect(hashOpenTab(domain, t)).toBe(viaViem);
      expect(hashOpenTab(domain, t)).toBe(contractDigest(chainId, structHash));
    }
    // the name is part of the digest
    expect(hashOpenTab(tabsDomain(4663, TABS), t)).not.toBe(openTabDigest("Other", 4663, t));
  });

  it("hashReceipt uses the domain Aphrodel Tabs, version 1", () => {
    const tabId = tabIdOf(42n, 9n);
    const cumulative = 123_456n;
    const domain = tabsDomain(4663, TABS);
    const viaViem = hashTypedData({
      domain: { name: "Aphrodel Tabs", version: "1", chainId: 4663, verifyingContract: TABS },
      types: { Receipt: [{ name: "tabId", type: "bytes32" }, { name: "cumulative", type: "uint128" }] },
      primaryType: "Receipt",
      message: { tabId, cumulative },
    });
    const structHash = keccak256(
      encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "uint128" }], [RECEIPT_TYPEHASH, tabId, cumulative]),
    );
    expect(hashReceipt(domain, tabId, cumulative)).toBe(viaViem);
    expect(hashReceipt(domain, tabId, cumulative)).toBe(contractDigest(4663, structHash));
    expect(hashReceipt(tabsDomain(46630, TABS), tabId, cumulative)).not.toBe(viaViem);
  });
});

describe("fee and reservation math", () => {
  it("feeFor charges 20 bps, rounded down", () => {
    expect(feeFor(10_000n)).toBe(20n);
    expect(feeFor(1_000_000n)).toBe(2_000n);
    expect(feeFor(499n)).toBe(0n);
    expect(feeFor(500n)).toBe(1n);
    expect(feeFor(0n)).toBe(0n);
  });

  it("reservationFor adds 1%, rounded up", () => {
    expect(reservationFor(0n)).toBe(0n);
    expect(reservationFor(1n)).toBe(2n);
    expect(reservationFor(100n)).toBe(101n);
    expect(reservationFor(101n)).toBe(103n);
    expect(reservationFor(50_000_000n)).toBe(50_500_000n);
    expect(reservationFor(50_000_001n)).toBe(50_500_002n);
  });

  it("parses USDG amounts and terms", () => {
    expect(parseUsdg("0.002")).toBe(2_000n);
    expect(parseUsdg("50")).toBe(50_000_000n);
    expect(parseUsdg(7n)).toBe(7n);
    expect(parseTerm("7d")).toBe(604_800);
    expect(parseTerm("12h")).toBe(43_200);
    expect(parseTerm(90)).toBe(90);
    expect(() => parseTerm("soon")).toThrow(/Bad term/);
  });
});

describe("TabsClient and chains", () => {
  it("maps the chain keys to Robinhood Chain and a local chain", () => {
    expect(chainFor("robinhood").id).toBe(4663);
    expect(chainFor("robinhood").rpcUrls.default.http[0]).toBe("https://rpc.mainnet.chain.robinhood.com");
    expect(chainFor("robinhood-development").id).toBe(46630);
    expect(chainFor("local", "http://127.0.0.1:9999").rpcUrls.default.http[0]).toBe("http://127.0.0.1:9999");
  });

  it("needs the tabs address, and USDG on a local chain", () => {
    expect(() => new TabsClient({ chain: "robinhood" } as never)).toThrow(/pass `tabs`/);
    expect(new TabsClient({ chain: "robinhood", tabs: TABS }).usdg).toBe(USDG_4663);
    expect(new TabsClient({ chain: "robinhood-development", tabs: TABS }).usdg).toBe(USDG_46630);
    expect(new TabsClient({ chain: chainFor("robinhood"), tabs: TABS }).usdg).toBe(USDG_4663);
    expect(() => new TabsClient({ chain: "local", tabs: TABS })).toThrow(/pass `usdg`/);
    const local = new TabsClient({ chain: "local", tabs: TABS, usdg: USDG_4663 });
    expect(local.domain).toEqual({ name: "Aphrodel Tabs", version: "1", chainId: 31337, verifyingContract: TABS });
  });

  it("names its scheme and MCP keys after Aphrodel", () => {
    expect(TAB_SCHEME).toBe("aphrodel-tab");
    expect(TAB_MCP_META).toEqual({ required: "aphrodel-tab/required", payment: "aphrodel-tab/payment", response: "aphrodel-tab/response" });
    expect(tabErrorMessage("InsufficientFree", { free: "3.00" })).toBe("The bond has 3.00 USDG of free collateral.");
    expect(tabErrorMessage("SomethingElse")).toBeNull();
  });
});

// ---------------------------------------------------------------- agent and provider on a stubbed chain

interface Chain {
  now: number;
  signer: Address;
  epoch: number;
  free: bigint;
  room: bigint;
  tabs: Map<string, { status: number; paid: bigint; max: bigint }>;
  calls: string[];
}

const NOW = 1_800_000_000;
const PRICE = 2_000n;
const CEILING = parseUsdg("50");
const TERM = 7 * 86_400;

function stubbedClient(key: Hex, chain: Chain): TabsClient {
  const c = new TabsClient({ chain: "robinhood", tabs: TABS, account: key });
  const bond = () => ({ signer: chain.signer, signerEpoch: chain.epoch, free: chain.free });
  return Object.assign(c, {
    now: async () => chain.now,
    getBond: async () => bond(),
    checkBond: async () => bond(),
    maxNewTabNow: async () => chain.room,
    openTab: async (t: OpenTabMessage) => {
      chain.calls.push("openTab");
      chain.tabs.set(tabIdOf(t.bondId, t.nonce), { status: 1, paid: 0n, max: t.max });
      return "0xaa" as Hex;
    },
    getTab: async (tabId: Hex) => {
      const t = chain.tabs.get(tabId) ?? { status: 0, paid: 0n, max: 0n };
      return { ...t, bondId: 1n, provider: TABS, signer: chain.signer, reservation: 0n, dueAt: 0n };
    },
    pay: async (tabId: Hex, amount: bigint) => {
      chain.calls.push(`pay ${amount}`);
      const t = chain.tabs.get(tabId)!;
      t.paid += amount;
      return "0xbb" as Hex;
    },
    release: async () => {
      chain.calls.push("release");
      return "0xcc" as Hex;
    },
    claim: async (_tabId: Hex, cumulative: bigint) => {
      chain.calls.push(`claim ${cumulative}`);
      return "0xdd" as Hex;
    },
  }) as unknown as TabsClient;
}

const LIMITS: AgentLimits = { maxCeilingPerProvider: CEILING, maxOpenCeilings: parseUsdg("100"), maxPricePerRequest: parseUsdg("0.01") };

function kit(opts: { limits?: Partial<AgentLimits>; mode?: "exact" | "upto" } = {}) {
  const signerKey = generatePrivateKey();
  const chain: Chain = {
    now: NOW,
    signer: privateKeyToAccount(signerKey).address,
    epoch: 1,
    free: parseUsdg("1000"),
    room: parseUsdg("1000"),
    tabs: new Map(),
    calls: [],
  };
  const providerClient = stubbedClient(generatePrivateKey(), chain);
  const provider = new ProviderTabs({
    client: providerClient,
    store: new MemoryProviderStore(),
    mode: opts.mode ?? "exact",
    price: PRICE,
    ceiling: CEILING,
    termSeconds: TERM,
  });
  const agentStore = new MemoryAgentStore();
  const agent = new AgentTabs({
    client: stubbedClient(generatePrivateKey(), chain),
    bondId: 1n,
    signer: signerKey,
    store: agentStore,
    limits: { ...LIMITS, ...opts.limits },
  });
  return { chain, provider, providerClient, agent, agentStore, signerKey };
}

async function openTab(k: ReturnType<typeof kit>) {
  const req = k.provider.requirements();
  const open = await k.agent.payment(req);
  const r = await k.provider.accept(open);
  if (!r.ok) throw new Error(`open refused: ${r.error}`);
  await k.agent.onSettlement(open, await k.provider.settlement(r.tabId, r.transaction));
  return { req, tabId: r.tabId };
}

describe("AgentTabs limits", () => {
  it("refuses a price above its per-request limit", async () => {
    const k = kit({ limits: { maxPricePerRequest: PRICE - 1n } });
    await expect(k.agent.payment(k.provider.requirements())).rejects.toThrow(AgentLimitError);
    await expect(k.agent.payment(k.provider.requirements())).rejects.toThrow("Price above the agent limit.");
    expect(await k.agentStore.list()).toEqual([]);
  });

  it("refuses a ceiling above its limit, a provider off its allowlist, and too much open at once", async () => {
    await expect(kit({ limits: { maxCeilingPerProvider: CEILING - 1n } }).agent.payment(kit().provider.requirements())).rejects.toThrow(
      "Ceiling above the agent limit.",
    );
    const listed = kit({ limits: { allowlist: [TABS] } });
    await expect(listed.agent.payment(listed.provider.requirements())).rejects.toThrow("Provider not on the agent allowlist.");
    const k = kit({ limits: { maxOpenCeilings: CEILING + CEILING / 2n } });
    await openTab(k);
    const other = kit().provider.requirements();
    await expect(k.agent.payment(other)).rejects.toThrow("Open ceilings above the agent limit.");
  });

  it("refuses another scheme or another contract", async () => {
    const k = kit();
    const req = k.provider.requirements();
    await expect(k.agent.payment({ ...req, scheme: "exact" } as never)).rejects.toThrow("Not a tab requirement.");
    await expect(k.agent.payment({ ...req, extra: { ...req.extra, contract: k.chain.signer } })).rejects.toThrow("Unknown tabs contract.");
  });
});

describe("ProviderTabs.accept", () => {
  it("opens a tab, then takes receipts in order", async () => {
    const k = kit();
    const { req, tabId } = await openTab(k);
    expect(req.scheme).toBe("aphrodel-tab");
    expect(req.network).toBe("eip155:4663");
    expect(req.asset).toBe(USDG_4663);
    expect(req.extra.minFree).toBe(reservationFor(CEILING).toString());
    expect(k.chain.calls).toEqual(["openTab"]);
    expect((await k.provider.store.get(tabId))?.status).toBe("open");
    const next = await k.agent.payment(req);
    expect(next.payload).toMatchObject({ kind: "receipt", tabId, cumulative: "4000" });
    expect(await k.provider.accept(next)).toMatchObject({ ok: true, tabId, cumulative: 4_000n });
    expect((await k.provider.store.get(tabId))?.cumulative).toBe("4000");
  });

  it("rejects a receipt signed by the wrong key, and still takes the good one", async () => {
    const k = kit();
    const { req, tabId } = await openTab(k);
    const good = await k.agent.payment(req);
    if (good.payload.kind !== "receipt") throw new Error("expected a receipt");
    const stranger = privateKeyToAccount(generatePrivateKey());
    const forged: TabPaymentPayload = structuredClone(good);
    if (forged.payload.kind !== "receipt") throw new Error("expected a receipt");
    forged.payload.receiptSig = await stranger.signTypedData({
      domain: tabsDomain(4663, TABS),
      types: { Receipt: [{ name: "tabId", type: "bytes32" }, { name: "cumulative", type: "uint128" }] },
      primaryType: "Receipt",
      message: { tabId, cumulative: BigInt(forged.payload.cumulative) },
    });
    expect(await k.provider.accept(forged)).toEqual({ ok: false, error: "bad_signature" });
    expect((await k.provider.store.get(tabId))?.cumulative).toBe("2000");
    expect((await k.provider.accept(good)).ok).toBe(true);
  });

  it("rejects an open signed by a key that is not the bond's signer", async () => {
    const k = kit();
    const open = await k.agent.payment(k.provider.requirements());
    k.chain.signer = privateKeyToAccount(generatePrivateKey()).address;
    expect(await k.provider.accept(open)).toEqual({ ok: false, error: "bad_signature" });
    expect(k.chain.calls).toEqual([]);
  });

  it("rejects the other bad cases in order", async () => {
    const k = kit();
    const req = k.provider.requirements();
    const open = await k.agent.payment(req);
    const opened = await k.provider.accept(open);
    if (!opened.ok) throw new Error(opened.error);
    expect(await k.provider.accept(open)).toEqual({ ok: false, error: "nonce_used" });
    await k.agent.onSettlement(open, await k.provider.settlement(opened.tabId, opened.transaction));
    const good = await k.agent.payment(req);
    const mut = (f: (p: TabPaymentPayload) => void) => {
      const c = structuredClone(good);
      f(c);
      return c;
    };
    expect(await k.provider.accept(mut((p) => ((p.accepted as { scheme: string }).scheme = "exact")))).toEqual({ ok: false, error: "unsupported_scheme" });
    expect(await k.provider.accept(mut((p) => (p.accepted.payTo = TABS)))).toEqual({ ok: false, error: "wrong_pay_to" });
    expect(await k.provider.accept(mut((p) => (p.accepted.extra.contract = k.chain.signer)))).toEqual({ ok: false, error: "wrong_contract" });
    expect(await k.provider.accept(mut((p) => p.payload.kind === "receipt" && (p.payload.tabId = tabIdOf(9n, 9n))))).toEqual({
      ok: false,
      error: "unknown_tab",
    });
    k.chain.now = NOW + TERM - 3_000;
    expect(await k.provider.accept(good)).toEqual({ ok: false, error: "tab_closing" });

    const short = kit();
    short.chain.room = CEILING - 1n;
    expect(await short.provider.accept(await short.agent.payment(short.provider.requirements()))).toEqual({ ok: false, error: "insufficient_bond" });
  });

  it("deletes a pending tab when its registration fails", async () => {
    const k = kit();
    const open = await k.agent.payment(k.provider.requirements());
    Object.assign(k.providerClient, {
      openTab: async () => {
        throw new Error("reverted");
      },
    });
    expect(await k.provider.accept(open)).toEqual({ ok: false, error: "register_failed" });
    const tabId = open.payload.kind === "open" ? open.payload.receipt.tabId : ("0x" as Hex);
    expect(await k.provider.store.get(tabId)).toBeUndefined();
  });
});

describe("settlement, payment and the keeper", () => {
  it("invoices near the due time and the agent pays at most what it signed, plus the fee through the client", async () => {
    const k = kit();
    const { req, tabId } = await openTab(k);
    const r2 = await k.agent.payment(req);
    expect((await k.provider.accept(r2)).ok).toBe(true);
    k.chain.now = NOW + TERM - 21_600;
    const s = await k.provider.settlement(tabId, "");
    expect(s.extra?.invoice).toEqual({ amountDue: "4000", dueAt: NOW + TERM });
    expect(await k.agent.onSettlement(r2, s)).toBe("0xbb");
    expect(k.chain.calls).toEqual(["openTab", "pay 4000"]);
    expect((await k.agentStore.get(tabId))?.paid).toBe("4000");
  });

  it("releases a paid tab early and claims an owed one after the grace", async () => {
    const paid = kit();
    const a = await openTab(paid);
    paid.chain.tabs.get(a.tabId)!.paid = PRICE;
    expect(await paid.provider.keeperTick()).toEqual([{ tabId: a.tabId, action: "released" }]);
    expect(paid.chain.calls).toEqual(["openTab", "release"]);

    const owed = kit();
    const b = await openTab(owed);
    expect(await owed.provider.keeperTick()).toEqual([]);
    owed.chain.now = NOW + TERM + 24 * 3_600;
    expect(await owed.provider.keeperTick()).toEqual([{ tabId: b.tabId, action: "claimed", detail: "2000" }]);
    expect(owed.chain.calls).toEqual(["openTab", "claim 2000"]);
    expect(await owed.provider.store.listOpen()).toEqual([]);
  });
});

describe("keeper: failures stay per tab, alerts reach the provider", () => {
  const GRACE = 24 * 3_600;
  const WINDOW = 7 * 86_400;
  const A = tabIdOf(1n, 1n);
  const B = tabIdOf(1n, 2n);
  const record = (tabId: Hex, over: Record<string, unknown> = {}) =>
    ({ tabId, bondId: "1", signer: TABS, max: "50000000", dueAt: NOW, cumulative: "2000", receiptSig: "0x01" as Hex, consumed: "2000", paid: "0", status: "open" as const, ...over });
  async function keeper(now: number, failing: { claim?: Hex; getTab?: Hex }, paidB = 0n) {
    const chain: Chain = { now, signer: TABS, epoch: 1, free: 0n, room: 0n, tabs: new Map(), calls: [] };
    chain.tabs.set(A, { status: 1, paid: 0n, max: 50_000_000n });
    chain.tabs.set(B, { status: 1, paid: paidB, max: 50_000_000n });
    const client = stubbedClient(generatePrivateKey(), chain);
    const claim = client.claim.bind(client);
    const getTab = client.getTab.bind(client);
    Object.assign(client, {
      claim: async (id: Hex, cumulative: bigint, sig: Hex) => {
        if (id === failing.claim) throw new Error("execution reverted: BadSignature");
        return claim(id, cumulative, sig);
      },
      getTab: async (id: Hex) => {
        if (id === failing.getTab) throw new Error("fetch failed");
        return getTab(id);
      },
    });
    const alerts: string[] = [];
    const store = new MemoryProviderStore();
    await store.put(record(A));
    await store.put(record(B));
    const provider = new ProviderTabs({ client, store, mode: "exact", price: PRICE, ceiling: CEILING, termSeconds: TERM, onAlert: (_r, m) => alerts.push(m) });
    return { actions: await provider.keeperTick(), alerts, chain, store };
  }

  it("a claim that reverts on one tab still lets the next tab be claimed", async () => {
    const k = await keeper(NOW + GRACE + 3_600, { claim: A });
    expect(k.actions).toEqual([
      { tabId: A, action: "failed", detail: "execution reverted: BadSignature" },
      { tabId: B, action: "claimed", detail: "2000" },
    ]);
    expect(k.alerts).toEqual([]);
    expect((await k.store.get(A))?.status).toBe("open"); // tried again on the next pass
    expect((await k.store.get(B))?.status).toBe("closed");
  });

  it("an RPC error on one tab does not stop the release of a paid one", async () => {
    const k = await keeper(NOW, { getTab: A }, 2_000n);
    expect(k.actions).toEqual([
      { tabId: A, action: "failed", detail: "fetch failed" },
      { tabId: B, action: "released" },
    ]);
  });

  it("alerts when a claim still fails in the last 24 hours of the window", async () => {
    const k = await keeper(NOW + GRACE + WINDOW - 3_600, { claim: A });
    expect(k.actions.filter((a) => a.tabId === A).map((a) => a.action)).toEqual(["failed", "alert"]);
    expect(k.alerts).toHaveLength(1);
    expect(k.alerts[0]).toMatch(/less than 24 hours/);
  });

  it("closes and alerts a tab whose claim window ended while owed, without sending a claim", async () => {
    const k = await keeper(NOW + GRACE + WINDOW, {});
    expect(k.actions).toEqual([
      { tabId: A, action: "lapsed", detail: "2000" },
      { tabId: A, action: "alert", detail: "2000" },
      { tabId: B, action: "lapsed", detail: "2000" },
      { tabId: B, action: "alert", detail: "2000" },
    ]);
    expect(k.chain.calls).toEqual([]);
    expect(k.alerts).toHaveLength(2);
    expect(await k.store.listOpen()).toEqual([]);
  });
});

describe("stores", () => {
  const dir = mkdtempSync(join(tmpdir(), "aphrodel-tabs-sdk-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const rec: ProviderTabRecord = {
    tabId: tabIdOf(1n, 1n),
    bondId: "1",
    signer: TABS,
    max: "50000000",
    dueAt: NOW,
    cumulative: "2000",
    receiptSig: "0x1234",
    consumed: "2000",
    paid: "0",
    status: "open",
  };

  it("SQLite keeps provider receipts and lists open tabs", async () => {
    const s = providerStoreFrom(`sqlite:${join(dir, "tabs.db")}`) as SqliteProviderStore;
    await s.put(rec);
    expect(await s.get(`0x${rec.tabId.slice(2).toUpperCase()}` as Hex)).toEqual(rec);
    await s.put({ ...rec, cumulative: "4000" });
    expect((await s.listOpen()).map((r) => r.cumulative)).toEqual(["4000"]);
    await s.delete(rec.tabId);
    expect(await s.get(rec.tabId)).toBeUndefined();
    s.close();
  });

  it("the file store survives a reopen", async () => {
    const path = join(dir, "agent", "tabs.json");
    const a = new FileAgentStore(path);
    await a.put({ tabId: rec.tabId, provider: TABS, bondId: "1", max: "50000000", dueAt: NOW, nonce: "1", highest: "2000", paid: "0", state: "open" });
    expect((await new FileAgentStore(path).get(rec.tabId))?.highest).toBe("2000");
  });
});
