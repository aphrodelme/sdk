import { describe, expect, it } from "vitest";
import { decodeFunctionData } from "viem";
import { PAID_REVIEW_TAG, reputationRegistryAbi, isReviewScore, paidReviewProof, scaleValue } from "../src/shared";
import { reviewCall, paidReviews } from "../src/reviews";

const TX = `0x${"ab".repeat(32)}` as const;

describe("paid reviews (SDK and shared)", () => {
  it("builds a giveFeedback call tagged as a paid review with its proof", () => {
    const data = reviewCall(7n, 95, { proof: TX.toUpperCase().replace("0X", "0x") as `0x${string}`, endpoint: "https://api.example.com/v1/report" });
    const { functionName, args } = decodeFunctionData({ abi: reputationRegistryAbi, data });
    expect(functionName).toBe("giveFeedback");
    expect(args).toEqual([7n, 95n, 0, PAID_REVIEW_TAG, TX, "https://api.example.com/v1/report", "", `0x${"0".repeat(64)}`]);
  });

  it("refuses a score outside 0 to 100 or with a fraction, and a malformed proof", () => {
    expect(() => reviewCall(7n, 101)).toThrow(/0 to 100/);
    expect(() => reviewCall(7n, 4.5)).toThrow(/0 to 100/);
    expect(() => reviewCall(7n, 50, { proof: "0x1234" })).toThrow(/64 hex/);
    expect(isReviewScore(0)).toBe(true);
    expect(() => paidReviewProof(TX)).not.toThrow();
    expect(scaleValue(4567n, 2)).toBe(45.67);
  });

  it("reads the API route", async () => {
    let seen = "";
    const f = (async (url: string) => {
      seen = url;
      return Response.json({ agentId: "7", paid: { reviews: 1, score: 90 } });
    }) as typeof fetch;
    const r = await paidReviews(7n, { api: "https://api.test/", fetch: f });
    expect(seen).toBe("https://api.test/v1/agents/7/reviews");
    expect(r.paid.score).toBe(90);
  });
});
