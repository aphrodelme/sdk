import type { Address } from "viem";

/**
 * Operator alerts: an account's owner names where Aphrodel tells them what happens to the account's agents, by a
 * signed webhook or Telegram. Amounts are decimal strings in base units, `...At` times are unix seconds.
 */

/** What an alert can be about. */
export const ALERT_EVENTS = [
  "approval-requested", // an agent asked its owner for more room (an approval link)
  "raise-proposed", // a raise of the caps was proposed on chain; it applies after the policy's increase delay
  "raise-applied", // a proposed raise was applied
  "session-paused",
  "session-revoked", // one session, or every session of the account
  "daily-80", // an agent has spent 80% of a token's daily cap
  "endpoint-down", // the agent's registered endpoints stopped answering the probe
] as const;
export type AlertEvent = (typeof ALERT_EVENTS)[number];

/** Header names on a webhook delivery. */
export const ALERT_SIGNATURE_HEADER = "x-aphrodel-signature";
export const ALERT_DELIVERY_HEADER = "x-aphrodel-delivery";
/** A receiver refuses a delivery whose timestamp is older than this. */
export const ALERT_SIGNATURE_TOLERANCE_S = 300;

/** The body of a webhook delivery (the same facts a Telegram message reads out). */
export interface AlertPayload {
  /** Stable per alert: a retry carries the same id, so a receiver can drop repeats. */
  id: string;
  type: AlertEvent | "test";
  chainId: number;
  account: Address;
  agentId: string | null;
  createdAt: number;
  /** Event facts: token, amounts in base units, readyAt, the approval link. Numbers and addresses only. */
  data: Record<string, string | number | null>;
  /** Where the owner acts on it. */
  url: string;
}
