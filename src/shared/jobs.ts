import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";

/**
 * Per-job escrow between agents (release "jobs", update 16; contracts/src/jobs/JOB-ESCROW.md). A client funds a job in USDG for an
 * ERC-8004 agent; the agent delivers; the client accepts (or anyone releases after the review window); undelivered jobs
 * refund; a dispute goes to the arbiter named in the terms, who can only split that job, within 14 days.
 */

/** ERC-8004 IdentityRegistry per chain (the escrow's `identity`). */
export const IDENTITY_REGISTRY: Record<number, Address> = {
  4663: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  46630: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
};

export const JOB_STATUS = ["None", "Open", "Delivered", "Disputed", "Released", "Refunded", "Resolved"] as const;
export type JobStatus = (typeof JOB_STATUS)[number];
export const JOB_FEE_BPS = 20;
export const JOB_MAX_DEADLINE = 90 * 86_400;
export const JOB_MIN_REVIEW = 3_600;
export const JOB_MAX_REVIEW = 30 * 86_400;
export const JOB_ARBITER_WINDOW = 14 * 86_400;

export interface JobTerms {
  agentId: bigint;
  amount: bigint;
  deadline: number;
  reviewWindow: number;
  arbiter: Address;
  termsHash: Hex;
  salt: Hex;
}

/** The job id the escrow will assign: keccak256(abi.encode(chainid, escrow, client, terms)). */
export function jobIdOf(chainId: number, escrow: Address, client: Address, t: JobTerms): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "address" },
        { type: "address" },
        {
          type: "tuple",
          components: [
            { name: "agentId", type: "uint256" },
            { name: "amount", type: "uint128" },
            { name: "deadline", type: "uint40" },
            { name: "reviewWindow", type: "uint40" },
            { name: "arbiter", type: "address" },
            { name: "termsHash", type: "bytes32" },
            { name: "salt", type: "bytes32" },
          ],
        },
      ],
      [BigInt(chainId), escrow, client, { ...t, deadline: t.deadline, reviewWindow: t.reviewWindow }],
    ),
  );
}

/** EIP-3009 ReceiveWithAuthorization typed data (the escrow is `to`, the job id is the nonce). */
export const receiveWithAuthorizationTypes = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

/** A job as the API lists it (amounts in USDG base units, as strings). */
export interface JobView {
  jobId: Hex;
  client: Address;
  agentId: string;
  amount: string;
  status: JobStatus;
  deadline: number;
  reviewWindow: number;
  arbiter: Address | null;
  termsHash: Hex;
  resultHash: Hex | null;
  resultUri: string | null;
  deliveredAt: number | null;
  disputedAt: number | null;
  toAgent: string | null;
  toClient: string | null;
  fee: string | null;
  rating: number | null;
  openedAt: number;
  updatedAt: number;
}

// Generated from contracts/out by scripts/gen-abi.mjs (AphrodelJobEscrow); keep in step with test/generated/aph.ts.
export const jobEscrowAbi = [{"type":"constructor","inputs":[{"name":"usdg_","type":"address","internalType":"contract IUSDG3009"},{"name":"identity_","type":"address","internalType":"contract IIdentityRegistry"},{"name":"treasury_","type":"address","internalType":"address"}],"stateMutability":"nonpayable"},{"type":"function","name":"ARBITER_WINDOW","inputs":[],"outputs":[{"name":"","type":"uint40","internalType":"uint40"}],"stateMutability":"view"},{"type":"function","name":"BPS","inputs":[],"outputs":[{"name":"","type":"uint16","internalType":"uint16"}],"stateMutability":"view"},{"type":"function","name":"FEE_BPS","inputs":[],"outputs":[{"name":"","type":"uint16","internalType":"uint16"}],"stateMutability":"view"},{"type":"function","name":"LAPSED_AGENT_SHARE_BPS","inputs":[],"outputs":[{"name":"","type":"uint16","internalType":"uint16"}],"stateMutability":"view"},{"type":"function","name":"MAX_DEADLINE","inputs":[],"outputs":[{"name":"","type":"uint40","internalType":"uint40"}],"stateMutability":"view"},{"type":"function","name":"MAX_REVIEW","inputs":[],"outputs":[{"name":"","type":"uint40","internalType":"uint40"}],"stateMutability":"view"},{"type":"function","name":"MIN_REVIEW","inputs":[],"outputs":[{"name":"","type":"uint40","internalType":"uint40"}],"stateMutability":"view"},{"type":"function","name":"accept","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"},{"name":"rating","type":"uint8","internalType":"uint8"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"decline","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"deliver","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"},{"name":"resultHash","type":"bytes32","internalType":"bytes32"},{"name":"resultURI","type":"string","internalType":"string"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"dispute","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"getJob","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"}],"outputs":[{"name":"","type":"tuple","internalType":"struct AphrodelJobEscrow.Job","components":[{"name":"client","type":"address","internalType":"address"},{"name":"amount","type":"uint128","internalType":"uint128"},{"name":"status","type":"uint8","internalType":"enum AphrodelJobEscrow.Status"},{"name":"deadline","type":"uint40","internalType":"uint40"},{"name":"reviewWindow","type":"uint40","internalType":"uint40"},{"name":"deliveredAt","type":"uint40","internalType":"uint40"},{"name":"disputedAt","type":"uint40","internalType":"uint40"},{"name":"arbiter","type":"address","internalType":"address"},{"name":"agentId","type":"uint256","internalType":"uint256"},{"name":"termsHash","type":"bytes32","internalType":"bytes32"},{"name":"resultHash","type":"bytes32","internalType":"bytes32"}]}],"stateMutability":"view"},{"type":"function","name":"identity","inputs":[],"outputs":[{"name":"","type":"address","internalType":"contract IIdentityRegistry"}],"stateMutability":"view"},{"type":"function","name":"jobIdOf","inputs":[{"name":"client","type":"address","internalType":"address"},{"name":"t","type":"tuple","internalType":"struct AphrodelJobEscrow.Terms","components":[{"name":"agentId","type":"uint256","internalType":"uint256"},{"name":"amount","type":"uint128","internalType":"uint128"},{"name":"deadline","type":"uint40","internalType":"uint40"},{"name":"reviewWindow","type":"uint40","internalType":"uint40"},{"name":"arbiter","type":"address","internalType":"address"},{"name":"termsHash","type":"bytes32","internalType":"bytes32"},{"name":"salt","type":"bytes32","internalType":"bytes32"}]}],"outputs":[{"name":"","type":"bytes32","internalType":"bytes32"}],"stateMutability":"view"},{"type":"function","name":"open","inputs":[{"name":"t","type":"tuple","internalType":"struct AphrodelJobEscrow.Terms","components":[{"name":"agentId","type":"uint256","internalType":"uint256"},{"name":"amount","type":"uint128","internalType":"uint128"},{"name":"deadline","type":"uint40","internalType":"uint40"},{"name":"reviewWindow","type":"uint40","internalType":"uint40"},{"name":"arbiter","type":"address","internalType":"address"},{"name":"termsHash","type":"bytes32","internalType":"bytes32"},{"name":"salt","type":"bytes32","internalType":"bytes32"}]}],"outputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"}],"stateMutability":"nonpayable"},{"type":"function","name":"openWithAuthorization","inputs":[{"name":"client","type":"address","internalType":"address"},{"name":"t","type":"tuple","internalType":"struct AphrodelJobEscrow.Terms","components":[{"name":"agentId","type":"uint256","internalType":"uint256"},{"name":"amount","type":"uint128","internalType":"uint128"},{"name":"deadline","type":"uint40","internalType":"uint40"},{"name":"reviewWindow","type":"uint40","internalType":"uint40"},{"name":"arbiter","type":"address","internalType":"address"},{"name":"termsHash","type":"bytes32","internalType":"bytes32"},{"name":"salt","type":"bytes32","internalType":"bytes32"}]},{"name":"validAfter","type":"uint256","internalType":"uint256"},{"name":"validBefore","type":"uint256","internalType":"uint256"},{"name":"signature","type":"bytes","internalType":"bytes"}],"outputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"}],"stateMutability":"nonpayable"},{"type":"function","name":"owed","inputs":[{"name":"","type":"address","internalType":"address"}],"outputs":[{"name":"","type":"uint256","internalType":"uint256"}],"stateMutability":"view"},{"type":"function","name":"pay","inputs":[{"name":"to","type":"address","internalType":"address"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"payeeOf","inputs":[{"name":"agentId","type":"uint256","internalType":"uint256"}],"outputs":[{"name":"","type":"address","internalType":"address"}],"stateMutability":"view"},{"type":"function","name":"refundExpired","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"releaseAfterReview","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"resolve","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"},{"name":"agentShareBps","type":"uint16","internalType":"uint16"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"resolveLapsed","inputs":[{"name":"jobId","type":"bytes32","internalType":"bytes32"}],"outputs":[],"stateMutability":"nonpayable"},{"type":"function","name":"totalOwed","inputs":[],"outputs":[{"name":"","type":"uint256","internalType":"uint256"}],"stateMutability":"view"},{"type":"function","name":"treasury","inputs":[],"outputs":[{"name":"","type":"address","internalType":"address"}],"stateMutability":"view"},{"type":"function","name":"usdg","inputs":[],"outputs":[{"name":"","type":"address","internalType":"contract IUSDG3009"}],"stateMutability":"view"},{"type":"event","name":"JobDeclined","inputs":[{"name":"jobId","type":"bytes32","indexed":true,"internalType":"bytes32"}],"anonymous":false},{"type":"event","name":"JobDelivered","inputs":[{"name":"jobId","type":"bytes32","indexed":true,"internalType":"bytes32"},{"name":"resultHash","type":"bytes32","indexed":false,"internalType":"bytes32"},{"name":"resultURI","type":"string","indexed":false,"internalType":"string"}],"anonymous":false},{"type":"event","name":"JobDisputed","inputs":[{"name":"jobId","type":"bytes32","indexed":true,"internalType":"bytes32"}],"anonymous":false},{"type":"event","name":"JobOpened","inputs":[{"name":"jobId","type":"bytes32","indexed":true,"internalType":"bytes32"},{"name":"agentId","type":"uint256","indexed":true,"internalType":"uint256"},{"name":"client","type":"address","indexed":true,"internalType":"address"},{"name":"amount","type":"uint128","indexed":false,"internalType":"uint128"},{"name":"deadline","type":"uint40","indexed":false,"internalType":"uint40"},{"name":"reviewWindow","type":"uint40","indexed":false,"internalType":"uint40"},{"name":"arbiter","type":"address","indexed":false,"internalType":"address"},{"name":"termsHash","type":"bytes32","indexed":false,"internalType":"bytes32"}],"anonymous":false},{"type":"event","name":"JobRefunded","inputs":[{"name":"jobId","type":"bytes32","indexed":true,"internalType":"bytes32"},{"name":"to","type":"address","indexed":true,"internalType":"address"},{"name":"amount","type":"uint256","indexed":false,"internalType":"uint256"}],"anonymous":false},{"type":"event","name":"JobReleased","inputs":[{"name":"jobId","type":"bytes32","indexed":true,"internalType":"bytes32"},{"name":"to","type":"address","indexed":true,"internalType":"address"},{"name":"toAgent","type":"uint256","indexed":false,"internalType":"uint256"},{"name":"fee","type":"uint256","indexed":false,"internalType":"uint256"},{"name":"rating","type":"uint8","indexed":false,"internalType":"uint8"}],"anonymous":false},{"type":"event","name":"JobResolved","inputs":[{"name":"jobId","type":"bytes32","indexed":true,"internalType":"bytes32"},{"name":"agentShareBps","type":"uint16","indexed":false,"internalType":"uint16"},{"name":"toAgent","type":"uint256","indexed":false,"internalType":"uint256"},{"name":"fee","type":"uint256","indexed":false,"internalType":"uint256"},{"name":"toClient","type":"uint256","indexed":false,"internalType":"uint256"},{"name":"lapsed","type":"bool","indexed":false,"internalType":"bool"}],"anonymous":false},{"type":"event","name":"Owed","inputs":[{"name":"to","type":"address","indexed":true,"internalType":"address"},{"name":"amount","type":"uint256","indexed":false,"internalType":"uint256"}],"anonymous":false},{"type":"event","name":"OwedPaid","inputs":[{"name":"to","type":"address","indexed":true,"internalType":"address"},{"name":"amount","type":"uint256","indexed":false,"internalType":"uint256"}],"anonymous":false},{"type":"error","name":"BadParams","inputs":[]},{"type":"error","name":"BadState","inputs":[]},{"type":"error","name":"FundingMismatch","inputs":[]},{"type":"error","name":"JobExists","inputs":[]},{"type":"error","name":"NoArbiter","inputs":[]},{"type":"error","name":"NotAgent","inputs":[]},{"type":"error","name":"NotArbiter","inputs":[]},{"type":"error","name":"NotClient","inputs":[]},{"type":"error","name":"Reentrant","inputs":[]},{"type":"error","name":"TooEarly","inputs":[]},{"type":"error","name":"TooLate","inputs":[]}] as const;
