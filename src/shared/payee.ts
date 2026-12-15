/**
 * Payee check (release "payee-check"): before an agent pays an x402 resource, it reads the public security card of the
 * payee (the resource's site, or a contract address) and refuses a payee that fails the operator's rule. Aphrodel only
 * carries the card's own numbers, never invents one: a payee with no card is `found: false` and every number is null.
 */

export interface PayeeCheck {
  /** What was looked up: the resource's origin (`https://host`) or a lowercased contract address. */
  input: string;
  /** Whether a security card exists for it. */
  found: boolean;
  project: string | null;
  /** The card's overall security score (0 to 100) and its word for it, as the card prints them; null when it shows none. */
  score: number | null;
  word: string | null;
  /** Open findings by severity on the card; null when the card shows no counts. */
  critical: number | null;
  high: number | null;
  medium: number | null;
  /** When Aphrodel read the card (ISO time). */
  readAt: string;
}

/** What the operator asks of a payee. Unset fields do not apply. */
export interface PayeeRule {
  /** Refuse a payee with no security card. */
  requireCard?: boolean;
  /** Lowest overall score accepted. */
  minScore?: number;
  /** Most open critical findings accepted (default 0). */
  maxCritical?: number;
  /** Most open high findings accepted. */
  maxHigh?: number;
}

export const DEFAULT_PAYEE_RULE: PayeeRule = { maxCritical: 0 };

export interface PayeeVerdict {
  ok: boolean;
  /** One plain sentence per rule the payee fails. */
  reasons: string[];
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * The lookup key for a payee: an https URL becomes its origin, a contract address its lowercase form. Anything else
 * (another scheme, a private host, a bare word) is not a payee input.
 */
export function payeeInput(raw: string): string | null {
  const s = raw.trim();
  if (ADDRESS.test(s)) return s.toLowerCase();
  if (!URL.canParse(s)) return null;
  const u = new URL(s);
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost" || host.endsWith(".localhost") || /^[\d.]+$/.test(host) || host.startsWith("[")) return null;
  return `https://${u.host.toLowerCase()}`;
}

interface CardViewLike {
  slug?: unknown;
  card?: {
    project?: unknown;
    counts?: Record<string, unknown> | null;
    overall?: { score?: unknown; word?: unknown } | null;
  } | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/** A card answer, reduced to what a payment decision needs. */
export function summarizeCard(input: string, view: CardViewLike | null, readAt: Date): PayeeCheck {
  const slug = view ? str(view.slug) : null;
  const card = view?.card ?? null;
  const counts = card?.counts ?? null;
  return {
    input,
    found: Boolean(slug && card),
    project: str(card?.project),
    score: num(card?.overall?.score),
    word: str(card?.overall?.word),
    critical: counts ? num(counts.critical) : null,
    high: counts ? num(counts.high) : null,
    medium: counts ? num(counts.medium) : null,
    readAt: readAt.toISOString(),
  };
}

/** Whether a payee passes the rule. A number the card does not show cannot fail a rule; `requireCard` covers that case. */
export function payeeVerdict(check: PayeeCheck, rule: PayeeRule = DEFAULT_PAYEE_RULE): PayeeVerdict {
  const reasons: string[] = [];
  if (!check.found) {
    if (rule.requireCard) reasons.push("No security card exists for this payee.");
    return { ok: reasons.length === 0, reasons };
  }
  if (rule.minScore !== undefined && check.score !== null && check.score < rule.minScore) {
    reasons.push(`This payee scores ${check.score}, under the ${rule.minScore} this agent accepts.`);
  }
  const maxCritical = rule.maxCritical ?? 0;
  if (check.critical !== null && check.critical > maxCritical) {
    reasons.push(`The payee has ${check.critical} open critical finding${check.critical === 1 ? "" : "s"}.`);
  }
  if (rule.maxHigh !== undefined && check.high !== null && check.high > rule.maxHigh) {
    reasons.push(`The payee has ${check.high} open high finding${check.high === 1 ? "" : "s"}, over the ${rule.maxHigh} this agent accepts.`);
  }
  return { ok: reasons.length === 0, reasons };
}
