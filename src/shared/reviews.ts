import { parseAbi, type Address, type Hex } from "viem";

/**
 * Paid reviews (release "paid-reviews"): the public ERC-8004 reputation registry takes feedback on an agent from any
 * address, so a score read from it is only as good as the list of clients it counts. Aphrodel counts the clients that
 * paid the agent: a settlement through Aphrodel's facilitator to the agent's payment address, or a job of the job
 * escrow that paid the agent. The score is the registry's own `getSummary` over that list, so anyone who has the list
 * (the API returns it) can read the same number from the chain.
 */

/** The canonical ERC-8004 reputation registry (ERC-1967 proxy) by chain. */
export const REPUTATION_REGISTRY: Record<number, Address> = {
  4663: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
};

/** Tag a paid review carries in tag1, so a reader can also filter the registry by it. */
export const PAID_REVIEW_TAG = "aphrodel-paid";

/** Scores are whole numbers from 0 to 100 (valueDecimals 0). */
export const REVIEW_SCORE_MAX = 100;

/** Most paying clients one answer counts (the registry reads every client's feedback in one call). */
export const PAID_CLIENTS_MAX = 200;

export const reputationRegistryAbi = parseAbi([
  "function giveFeedback(uint256 agentId, int128 value, uint8 valueDecimals, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
  "function revokeFeedback(uint256 agentId, uint64 feedbackIndex)",
  "function getClients(uint256 agentId) view returns (address[])",
  "function getSummary(uint256 agentId, address[] clientAddresses, string tag1, string tag2) view returns (uint64 count, int128 summaryValue, uint8 summaryValueDecimals)",
  "function readAllFeedback(uint256 agentId, address[] clientAddresses, string tag1, string tag2, bool includeRevoked) view returns (address[] clients, uint64[] feedbackIndexes, int128[] values, uint8[] valueDecimals, string[] tag1s, string[] tag2s, bool[] revokedStatuses)",
  "event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value, uint8 valueDecimals, string indexed indexedTag1, string tag1, string tag2, string endpoint, string feedbackURI, bytes32 feedbackHash)",
]);

/** One review from a paying client, as the registry holds it. */
export interface PaidReview {
  client: Address;
  index: number;
  /** The value scaled to a number (value / 10^decimals). */
  score: number;
  tag1: string;
  tag2: string;
}

export interface ReviewSummary {
  /** Feedback entries counted (revoked ones excluded). */
  reviews: number;
  /** The registry's summary value scaled to a number; null when there is nothing to count. */
  score: number | null;
}

export interface PaidReviews {
  agentId: string;
  registry: Address;
  /** Clients that paid this agent through Aphrodel, lowercased, at most PAID_CLIENTS_MAX. */
  paidClients: Address[];
  /** The registry's summary over the paying clients only. */
  paid: ReviewSummary;
  /** The registry's summary over every client that left feedback, for comparison. */
  all: ReviewSummary & { clients: number };
  /** The most recent reviews from paying clients, newest last, at most 20. */
  latest: PaidReview[];
  readAt: string;
}

/** A value and its decimals as a plain number (scores are small, so a float is exact enough). */
export function scaleValue(value: bigint, decimals: number): number {
  return Number(value) / 10 ** decimals;
}

/** Whether a number is a valid review score: a whole number from 0 to 100. */
export function isReviewScore(score: number): boolean {
  return Number.isInteger(score) && score >= 0 && score <= REVIEW_SCORE_MAX;
}

/** The tag2 a paid review carries: the settlement transaction or the job id it reviews. */
export function paidReviewProof(ref: Hex): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(ref)) throw new Error("Give the settlement transaction or the job id as 0x and 64 hex characters.");
  return ref.toLowerCase();
}
