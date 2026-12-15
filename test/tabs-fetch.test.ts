import { describe, expect, it, vi } from "vitest";
import { AgentLimitError, encodeHeader, HEADER_REQUIRED, HEADER_RESPONSE, HEADER_SIGNATURE, TAB_SCHEME, withTabs, type AgentTabs } from "../src/tabs/index";

const req = { scheme: TAB_SCHEME, network: "eip155:4663", amount: "1000", payTo: "0x0000000000000000000000000000000000000001" };
const required = { x402Version: 2, error: "payment required", resource: { url: "https://x", description: "", mimeType: "" }, accepts: [{ scheme: "exact" }, req] };
const paid = { x402Version: 2, accepted: req, payload: { kind: "receipt", tabId: "0x01", cumulative: "1000", receiptSig: "0x02" } };

function agentStub(payment: () => Promise<unknown>) {
  return { payment: vi.fn(payment), onSettlement: vi.fn(async () => null) } as unknown as AgentTabs & { payment: ReturnType<typeof vi.fn>; onSettlement: ReturnType<typeof vi.fn> };
}

describe("withTabs", () => {
  it("passes a non-402 response through untouched", async () => {
    const agent = agentStub(async () => paid);
    const f = vi.fn(async () => new Response("ok", { status: 200 }));
    const res = await withTabs(agent, { fetch: f as never })("https://x");
    expect(res.status).toBe(200);
    expect(agent.payment).not.toHaveBeenCalled();
  });

  it("pays a tab offer and records the settlement", async () => {
    const agent = agentStub(async () => paid);
    const settlement = { success: true, transaction: "", network: "eip155:4663", payer: "0xabc" };
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 402, headers: { [HEADER_REQUIRED]: encodeHeader(required) } }))
      .mockResolvedValueOnce(new Response("data", { status: 200, headers: { [HEADER_RESPONSE]: encodeHeader(settlement) } }));
    const res = await withTabs(agent, { fetch: f as never })("https://x", { headers: { accept: "application/json" } });
    expect(res.status).toBe(200);
    const sent = new Headers((f.mock.calls[1]![1] as RequestInit).headers);
    expect(sent.get(HEADER_SIGNATURE)).toBe(encodeHeader(paid));
    expect(sent.get("accept")).toBe("application/json");
    expect(agent.onSettlement).toHaveBeenCalledWith(paid, settlement);
  });

  it("retries once after a refused receipt, then gives back the last 402", async () => {
    const agent = agentStub(async () => paid);
    const f = vi.fn(async () => new Response("", { status: 402, headers: { [HEADER_REQUIRED]: encodeHeader(required) } }));
    const res = await withTabs(agent, { fetch: f as never })("https://x");
    expect(res.status).toBe(402);
    expect(f).toHaveBeenCalledTimes(3);
    expect(agent.onSettlement).toHaveBeenCalledTimes(2);
    expect(agent.onSettlement.mock.calls[0]![1]).toMatchObject({ success: false });
  });

  it("hands the 402 to the fallback when no tab is offered or the limits refuse", async () => {
    const fallback = vi.fn(async () => new Response("other rail", { status: 200 }));
    const noTab = vi.fn(async () => new Response(JSON.stringify({ ...required, accepts: [{ scheme: "exact" }] }), { status: 402 }));
    expect((await withTabs(agentStub(async () => paid), { fetch: noTab as never, fallback })("https://x")).status).toBe(200);
    const refused = agentStub(async () => {
      throw new AgentLimitError("over the per-request limit");
    });
    const f = vi.fn(async () => new Response("", { status: 402, headers: { [HEADER_REQUIRED]: encodeHeader(required) } }));
    expect((await withTabs(refused, { fetch: f as never, fallback })("https://x")).status).toBe(200);
    expect(fallback).toHaveBeenCalledTimes(2);
  });
});
