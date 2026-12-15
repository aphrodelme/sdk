import { decodeHeader, encodeHeader, HEADER_REQUIRED, HEADER_RESPONSE, HEADER_SIGNATURE, TAB_SCHEME } from "../shared";
import { AgentLimitError, type AgentTabs } from "./agent";
import type { TabPaymentRequired, TabRequirements, TabSettlement } from "./core";

export interface TabsFetchOptions {
  fetch?: typeof fetch;
  /** Called with the 402 when the provider offers no tab, or the agent's limits refuse this one (pay another way). */
  fallback?: (res: Response, input: RequestInfo | URL, init: RequestInit) => Promise<Response>;
}

/**
 * A fetch that pays on a tab: on a 402 that offers the "aphrodel-tab" scheme it opens or extends the tab with the
 * provider (within the agent's limits), signs the receipt for this request and retries once more if the provider
 * refuses the first one.
 */
export function withTabs(agent: AgentTabs, opts: TabsFetchOptions = {}) {
  const f = opts.fetch ?? fetch;
  return async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const first = await f(input, init);
    if (first.status !== 402) return first;
    const header = first.headers.get(HEADER_REQUIRED);
    const required: TabPaymentRequired | null = header ? decodeHeader<TabPaymentRequired>(header) : await first.clone().json().catch(() => null);
    const req = required?.accepts?.find((a): a is TabRequirements => a.scheme === TAB_SCHEME);
    if (!req) return opts.fallback ? opts.fallback(first, input, init) : first;
    let last = first;
    for (let attempt = 0; attempt < 2; attempt++) {
      let payment;
      try {
        payment = await agent.payment(req);
      } catch (e) {
        if (e instanceof AgentLimitError) return opts.fallback ? opts.fallback(first, input, init) : first;
        throw e;
      }
      const headers = new Headers(init.headers);
      headers.set(HEADER_SIGNATURE, encodeHeader(payment));
      const res = await f(input, { ...init, headers });
      const settled = res.headers.get(HEADER_RESPONSE);
      if (res.status === 402 || !settled) {
        await agent.onSettlement(payment, { success: false, transaction: "", network: req.network, payer: "" } as TabSettlement);
        last = res;
        continue;
      }
      await agent.onSettlement(payment, decodeHeader<TabSettlement>(settled));
      return res;
    }
    return last;
  };
}
