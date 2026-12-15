import { describe, expect, it } from "vitest";
import { draftFromReading, draftPolicy, replayPolicy } from "../src/index";

const reading = {
  per_payment_usdg: 2,
  per_day_usdg: 20,
  float_usdg: 5,
  valid_days: 14,
  increase_delay_hours: 48,
  understood: ["At most 2 USDG a payment"],
  not_enforceable: [],
};

describe("policy from a sentence", () => {
  it("turns a reading into atomic caps and fills what is missing", () => {
    expect(draftFromReading(reading).policy).toEqual({ perTx: "2000000", perDay: "20000000", floatMax: "5000000", validDays: 14, increaseDelay: 172_800 });
    const filled = draftFromReading({ ...reading, per_day_usdg: null, float_usdg: null, valid_days: null, increase_delay_hours: null });
    expect(filled.policy.perDay).toBe("20000000");
    expect(filled.assumed).toHaveLength(4);
  });

  it("replays top-ups and payments against the draft", () => {
    const { policy } = draftFromReading(reading);
    const r = replayPolicy(policy, "0x1", [{ day: 1, amount: 3_000_000n, ref: "0xa" }], [{ at: 90_000, amount: 6_000_000n, ref: "0xb" }], { from: 0, to: 1 });
    expect(r.refused).toBe(2);
  });

  it("posts the sentence and the signer, and surfaces the API's error", async () => {
    const seen: { url: string; body: string }[] = [];
    const ok = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: String(init.body) });
      return new Response(JSON.stringify({ policy: draftFromReading(reading).policy, understood: [], assumed: [], notEnforceable: [], replay: null, readAt: "" }));
    }) as typeof fetch;
    const d = await draftPolicy("2 a call", { signer: "0xabc", api: "https://api.example/", fetch: ok });
    expect(d.policy.perTx).toBe("2000000");
    expect(seen[0]).toEqual({ url: "https://api.example/v1/policy/draft", body: JSON.stringify({ text: "2 a call", signer: "0xabc" }) });
    const bad = (async () => new Response(JSON.stringify({ error: "Write the agent's limits in a sentence." }), { status: 400 })) as typeof fetch;
    await expect(draftPolicy("", { fetch: bad })).rejects.toThrow(/limits in a sentence/);
  });
});
