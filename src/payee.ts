import { DEFAULT_PAYEE_RULE, payeeInput, payeeVerdict, type PayeeCheck, type PayeeRule, type PayeeVerdict } from "./shared";

// The payee types and the verdict live in ./shared.

/** The Aphrodel API a payee check reads by default. */
export const APHRODEL_API = "https://api.aphrodel.me";

/** Thrown by `AgentClient.x402Fetch` when the payee fails the agent's payee rule; nothing was signed or paid. */
export class PayeeRefused extends Error {
  constructor(
    readonly check: PayeeCheck,
    readonly verdict: PayeeVerdict,
  ) {
    super(`Payee refused: ${verdict.reasons.join(" ")}`);
    this.name = "PayeeRefused";
  }
}

/**
 * Reads the payee's public security card through the Aphrodel API (`GET /v1/payee/check`). `input` is the resource URL (its
 * origin is what is looked up) or a contract address.
 */
export async function checkPayee(input: string, opts: { api?: string; fetch?: typeof fetch } = {}): Promise<PayeeCheck> {
  const key = payeeInput(input);
  if (!key) throw new Error("Give the payee as an https address or a contract address.");
  const f = opts.fetch ?? fetch;
  const r = await f(`${(opts.api ?? APHRODEL_API).replace(/\/+$/, "")}/v1/payee/check?input=${encodeURIComponent(key)}`, {
    headers: { accept: "application/json" },
  });
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Payee check answered ${r.status}.`);
  }
  return (await r.json()) as PayeeCheck;
}

/** Options for `x402Fetch`: with `payee`, the resource's site is checked before anything is signed. */
export interface PayeeGuard {
  rule?: PayeeRule;
  api?: string;
  fetch?: typeof fetch;
}

/** Checks a resource's payee and throws `PayeeRefused` when it fails the rule. */
export async function guardPayee(resourceUrl: string, guard: PayeeGuard): Promise<PayeeCheck> {
  const check = await checkPayee(resourceUrl, { api: guard.api, fetch: guard.fetch });
  const verdict = payeeVerdict(check, guard.rule ?? DEFAULT_PAYEE_RULE);
  if (!verdict.ok) throw new PayeeRefused(check, verdict);
  return check;
}
