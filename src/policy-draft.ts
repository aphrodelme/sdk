import type { PolicyDraftResponse } from "./shared";

/**
 * Policy from a sentence (release "policy-sentence"): sends the operator's limits in plain words to the Aphrodel API and
 * returns USDG caps the policy module accepts, what was assumed, what the module cannot enforce, and, with a signer, a
 * replay of that signer's last 30 days against the draft. Nothing is signed or sent on chain.
 */
export async function draftPolicy(
  text: string,
  opts: { signer?: string; api?: string; fetch?: typeof fetch } = {},
): Promise<PolicyDraftResponse> {
  const f = opts.fetch ?? fetch;
  const r = await f(`${(opts.api ?? "https://api.aphrodel.me").replace(/\/+$/, "")}/v1/policy/draft`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(opts.signer ? { text, signer: opts.signer } : { text }),
  });
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `The policy draft answered ${r.status}.`);
  }
  return (await r.json()) as PolicyDraftResponse;
}
