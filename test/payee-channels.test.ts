import { describe, expect, it } from "vitest";
import { payeeInput, payeeVerdict, summarizeCard, BATCH_SETTLEMENT, type PayeeCheck } from "../src/shared";
import { checkPayee, guardPayee, PayeeRefused } from "../src/payee";
import { channelDeposit } from "../src/channels";

const AT = new Date("2026-12-14T12:00:00Z");

/** A card answer shaped like the live one (only the fields the check reads, plus noise). */
const cardView = (over: { score?: number | null; word?: string | null; critical?: number; high?: number; counts?: null } = {}) => ({
  slug: "example-com",
  scanId: "s1",
  card: {
    project: "example.com",
    state: "none",
    counts: over.counts === null ? null : { critical: over.critical ?? 0, high: over.high ?? 0, medium: 2, low: 5, info: 1 },
    overall: over.score === null ? null : { score: over.score ?? 72, word: over.word ?? "FAIR", parts: [] },
    flags: { bad: [], good: [] },
  },
});

/** The Aphrodel API route `GET /v1/payee/check`, answering a fixed card for example.com and nothing else. */
const api = (card = cardView()) =>
  (async (url: string) => {
    const input = new URL(url).searchParams.get("input")!;
    return Response.json(summarizeCard(input, input === "https://example.com" ? card : null, AT));
  }) as typeof fetch;

describe("payee input", () => {
  it("keeps the origin of an https URL and lowercases a contract address", () => {
    expect(payeeInput("https://API.Example.com/v1/data?q=1")).toBe("https://api.example.com");
    expect(payeeInput(" 0xAbCdEf0000000000000000000000000000000001 ")).toBe("0xabcdef0000000000000000000000000000000001");
  });
  it("refuses other schemes, private hosts, credentials and bare words", () => {
    for (const bad of ["http://example.com", "https://localhost/x", "https://127.0.0.1", "https://user:pw@example.com", "example.com", "0x1234"]) {
      expect(payeeInput(bad), bad).toBeNull();
    }
  });
});

describe("payee verdict", () => {
  it("refuses open critical findings by default and applies the operator's limits", () => {
    const clean = summarizeCard("https://a.example", cardView({ score: 80 }), AT);
    const critical = summarizeCard("https://b.example", cardView({ score: 80, critical: 2 }), AT);
    expect(payeeVerdict(clean).ok).toBe(true);
    expect(payeeVerdict(critical)).toEqual({ ok: false, reasons: ["The payee has 2 open critical findings."] });
    expect(payeeVerdict(clean, { minScore: 90 }).reasons[0]).toContain("under the 90");
    expect(payeeVerdict(summarizeCard("https://c.example", cardView({ high: 3 }), AT), { maxHigh: 1 }).ok).toBe(false);
  });
  it("lets a payee without a card through unless the rule asks for one", () => {
    const none: PayeeCheck = summarizeCard("https://new.example", null, AT);
    expect(payeeVerdict(none).ok).toBe(true);
    expect(payeeVerdict(none, { requireCard: true }).ok).toBe(false);
  });
});

describe("payee guard", () => {
  it("checks the resource's origin through the API", async () => {
    const c = await checkPayee("https://example.com/paid/report?id=7", { api: "https://api.test", fetch: api() });
    expect(c.input).toBe("https://example.com");
    expect(c.score).toBe(72);
  });
  it("refuses a payee that fails the rule before anything is signed", async () => {
    await expect(guardPayee("https://example.com/x", { api: "https://api.test", fetch: api(cardView({ critical: 1 })) })).rejects.toBeInstanceOf(PayeeRefused);
    await expect(guardPayee("https://example.com/x", { api: "https://api.test", fetch: api(), rule: { minScore: 50 } })).resolves.toMatchObject({ found: true });
  });
  it("refuses an input that is not a payee", async () => {
    await expect(checkPayee("http://example.com", { api: "https://api.test", fetch: api() })).rejects.toThrow(/https address/);
  });
});

describe("channel deposit sizing", () => {
  it("keeps the deposit under the agent's limit and refuses a top-up that alone exceeds it", () => {
    expect(channelDeposit({ depositAmount: "5000000", minimumDepositAmount: "1000" }, 1_000_000n)).toBe("1000000");
    expect(channelDeposit({ depositAmount: "50000", minimumDepositAmount: "1000" }, 1_000_000n)).toBe("50000");
    // raised to the facilitator's smallest deposit (0.01 USDG)
    expect(channelDeposit({ depositAmount: "5000", minimumDepositAmount: "1000" }, 1_000_000n)).toBe("10000");
    expect(channelDeposit({ depositAmount: "500", minimumDepositAmount: "20000" }, 1_000_000n)).toBe("20000");
    expect(channelDeposit({ depositAmount: "500", minimumDepositAmount: "1000" }, 5_000n)).toBe("5000");
    expect(channelDeposit({ depositAmount: "5000000", minimumDepositAmount: "2000000" }, 1_000_000n)).toBe(false);
  });
  it("uses the canonical batch-settlement contract", () => {
    expect(BATCH_SETTLEMENT.settlement).toBe("0x4020074e9dF2ce1deE5A9C1b5c3f541D02a10003");
  });
});
