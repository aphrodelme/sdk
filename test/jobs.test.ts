import { describe, expect, it } from "vitest";
import { decodeFunctionData, keccak256, toHex } from "viem";
import { jobEscrowAbi, jobIdOf } from "../src/shared";
import { hireTerms, jobCalls } from "../src/jobs";

describe("jobs (update 16)", () => {
  it("jobIdOf matches abi.encode(chainid, escrow, client, terms) as the escrow computes it", () => {
    // vector: cast keccak $(cast abi-encode "f(uint256,address,address,(uint256,uint128,uint40,uint40,address,bytes32,bytes32))" ...)
    const id = jobIdOf(46630, "0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222", {
      agentId: 519n,
      amount: 2_000_000n,
      deadline: 1_800_000_000,
      reviewWindow: 86_400,
      arbiter: "0x3333333333333333333333333333333333333333",
      termsHash: `0x${"ab".repeat(32)}`,
      salt: `0x${"01".repeat(32)}`,
    });
    expect(id).toBe("0xbfc6527db48dd3a9dedb6cea7d1dc7215751348b7fcedd8f11eade3a5391666d");
  });

  it("hireTerms hashes the brief, salts each hire and enforces the escrow's bounds", () => {
    const now = 1_800_000_000;
    const t = hireTerms({ agentId: 7n, amount: 1_000_000n, brief: "summarise" }, now);
    expect(t.termsHash).toBe(keccak256(toHex("summarise")));
    expect(t.deadline).toBe(now + 3 * 86_400);
    expect(t.reviewWindow).toBe(86_400);
    expect(t.arbiter).toBe("0x0000000000000000000000000000000000000000");
    expect(hireTerms({ agentId: 7n, amount: 1n, brief: "x" }, now).salt).not.toBe(t.salt);
    expect(() => hireTerms({ agentId: 7n, amount: 0n, brief: "x" }, now)).toThrow(/above zero/);
    expect(() => hireTerms({ agentId: 7n, amount: 5n, brief: "x", maxAmount: 4n }, now)).toThrow(/limit/);
    expect(() => hireTerms({ agentId: 7n, amount: 5n, brief: "x", deliverWithin: 91 * 86_400 }, now)).toThrow(/90 days/);
    expect(() => hireTerms({ agentId: 7n, amount: 5n, brief: "x", reviewWindow: 3_599 }, now)).toThrow(/review window/);
    expect(() => hireTerms({ agentId: 7n, amount: 5n, brief: "x", reviewWindow: 30 * 86_400 + 1 }, now)).toThrow(/review window/);
  });

  it("jobCalls encode the escrow's functions and refuse out-of-range values", () => {
    const id = `0x${"cd".repeat(32)}` as const;
    const accept = decodeFunctionData({ abi: jobEscrowAbi, data: jobCalls.accept(id, 4) });
    expect(accept.functionName).toBe("accept");
    expect(accept.args).toEqual([id, 4]);
    const deliver = decodeFunctionData({ abi: jobEscrowAbi, data: jobCalls.deliver(id, "result", "ipfs://x") });
    expect(deliver.args).toEqual([id, keccak256(toHex("result")), "ipfs://x"]);
    expect(() => jobCalls.accept(id, 0)).toThrow(/1 to 5/);
    expect(() => jobCalls.accept(id, 6)).toThrow(/1 to 5/);
    expect(() => jobCalls.resolve(id, 10_001)).toThrow(/basis points/);
    expect(decodeFunctionData({ abi: jobEscrowAbi, data: jobCalls.refundExpired(id) }).functionName).toBe("refundExpired");
  });
});
