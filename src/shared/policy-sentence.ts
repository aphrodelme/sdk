/**
 * Policy from a sentence (release "policy-sentence"): an operator writes the agent's limits in plain words; the API turns
 * them into USDG caps for the policy module, and replays the signer's last 30 days of top-ups and payments against the
 * draft, so the operator sees which ones it would refuse before opening the session. The draft is a suggestion: nothing is
 * signed or sent, and every number it holds either comes from the sentence or is listed in `assumed`.
 */

export const POLICY_SENTENCE_MAX = 600;
export const REPLAY_DAYS = 30;
const USDG = 1_000_000;
const MAX_USDG = 1_000_000_000;

/** What the model read from the sentence, in USDG and plain units; null where the sentence says nothing. */
export interface SentenceReading {
  per_payment_usdg: number | null;
  per_day_usdg: number | null;
  float_usdg: number | null;
  valid_days: number | null;
  increase_delay_hours: number | null;
  /** Short lines, in the operator's terms, of what the policy will hold. */
  understood: string[];
  /** Asks in the sentence the policy module cannot enforce (for example a list of sites, a time of day). */
  not_enforceable: string[];
}

/** A session policy for one USDG cap, in atomic units (6 decimals) and seconds. */
export interface DraftPolicy {
  perTx: string;
  perDay: string;
  floatMax: string;
  validDays: number;
  increaseDelay: number;
}

export interface ReplayItem {
  kind: "top-up" | "payment";
  /** Unix seconds of the day (top-ups) or the settlement (payments). */
  at: number;
  amount: string;
  ok: boolean;
  /** Why the draft would refuse it; null when it passes. */
  reason: string | null;
  ref: string;
}

export interface PolicyReplay {
  signer: string;
  from: number;
  to: number;
  items: ReplayItem[];
  topUps: number;
  payments: number;
  refused: number;
}

export interface PolicyDraftResponse {
  policy: DraftPolicy;
  understood: string[];
  /** Values the sentence did not give, filled with a stated default. */
  assumed: string[];
  notEnforceable: string[];
  replay: PolicyReplay | null;
  readAt: string;
}

const atomic = (usdg: number) => BigInt(Math.round(usdg * USDG));
const usd = (a: bigint) => `${Number(a) / USDG} USDG`;
const positive = (v: number | null): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_USDG;

/**
 * Turns a reading into a policy the module accepts: per payment and float at most the daily cap (`BadCaps` otherwise),
 * an increase delay from 1 hour to 30 days, 1 to 365 days of validity. Fills what the sentence left out with a stated
 * default. Throws when the sentence names no amount at all.
 */
export function draftFromReading(r: SentenceReading): { policy: DraftPolicy; assumed: string[] } {
  const assumed: string[] = [];
  let perTx = positive(r.per_payment_usdg) ? atomic(r.per_payment_usdg) : null;
  let perDay = positive(r.per_day_usdg) ? atomic(r.per_day_usdg) : null;
  if (perTx === null && perDay === null) throw new Error("Say at least how much the agent may pay at once or in a day.");
  if (perDay === null) {
    perDay = perTx! * 10n;
    assumed.push(`A daily cap of ${usd(perDay)}, ten payments at the per-payment limit.`);
  }
  if (perTx === null) {
    perTx = perDay;
    assumed.push(`A per-payment limit of ${usd(perTx)}, the daily cap.`);
  }
  if (perTx > perDay) {
    assumed.push(`The per-payment limit is lowered to the daily cap, ${usd(perDay)}: the module refuses a larger one.`);
    perTx = perDay;
  }
  let floatMax = positive(r.float_usdg) ? atomic(r.float_usdg) : perDay;
  if (!positive(r.float_usdg)) assumed.push(`A float of ${usd(floatMax)}, the daily cap.`);
  if (floatMax > perDay) {
    assumed.push(`The float is lowered to the daily cap, ${usd(perDay)}: the module refuses a larger one.`);
    floatMax = perDay;
  }
  let validDays = typeof r.valid_days === "number" && Number.isInteger(r.valid_days) ? r.valid_days : 30;
  if (validDays !== r.valid_days) assumed.push("Valid for 30 days.");
  if (validDays > 365 || validDays < 1) assumed.push(`Validity set to ${Math.min(365, Math.max(1, validDays))} days, the range a session takes.`);
  validDays = Math.min(365, Math.max(1, validDays));
  let hours = typeof r.increase_delay_hours === "number" && Number.isFinite(r.increase_delay_hours) ? r.increase_delay_hours : 24;
  if (hours !== r.increase_delay_hours) assumed.push("A raise of any cap waits 24 hours.");
  if (hours > 720 || hours < 1) assumed.push(`The raise delay is set to ${Math.min(720, Math.max(1, hours))} hours: the module takes 1 hour to 30 days.`);
  hours = Math.min(720, Math.max(1, hours));
  return { policy: { perTx: perTx.toString(), perDay: perDay.toString(), floatMax: floatMax.toString(), validDays, increaseDelay: Math.round(hours * 3600) }, assumed };
}

/**
 * Replays a signer's history against a draft. Top-ups are what the policy module checks: each must be at most the
 * per-payment limit, and a day's top-ups together at most the daily cap. A payment is paid from the float, so it must fit
 * in the float cap.
 */
export function replay(
  policy: DraftPolicy,
  signer: string,
  topUps: { day: number; amount: bigint; ref: string }[],
  payments: { at: number; amount: bigint; ref: string }[],
  window: { from: number; to: number },
): PolicyReplay {
  const perTx = BigInt(policy.perTx);
  const perDay = BigInt(policy.perDay);
  const floatMax = BigInt(policy.floatMax);
  const items: ReplayItem[] = [];
  const spent = new Map<number, bigint>();
  for (const t of [...topUps].sort((a, b) => a.day - b.day)) {
    const before = spent.get(t.day) ?? 0n;
    let reason: string | null = null;
    if (t.amount > perTx) reason = `Over the ${usd(perTx)} per-payment limit.`;
    else if (before + t.amount > perDay) reason = `Over the ${usd(perDay)} daily cap with ${usd(before)} already topped up that day.`;
    if (!reason) spent.set(t.day, before + t.amount);
    items.push({ kind: "top-up", at: t.day * 86_400, amount: t.amount.toString(), ok: reason === null, reason, ref: t.ref });
  }
  for (const p of payments) {
    const reason = p.amount > floatMax ? `Larger than the ${usd(floatMax)} float.` : null;
    items.push({ kind: "payment", at: p.at, amount: p.amount.toString(), ok: reason === null, reason, ref: p.ref });
  }
  items.sort((a, b) => a.at - b.at);
  return { signer, from: window.from, to: window.to, items, topUps: topUps.length, payments: payments.length, refused: items.filter((i) => !i.ok).length };
}
