/**
 * Update 18 quantum-safe approvals (release "pq-approvals", contracts/src/pq/PQ-COSIGNER.md): AphrodelPqCosigner sits in
 * an operator's Safe as an owner, so every Safe transaction and Safe ERC-1271 signature needs an SLH-DSA-SHA2-128s
 * (FIPS 205) signature next to the ECDSA one.
 */
import type { Address } from "viem";

export const PQ_CONTEXT = "aphrodel/pq-cosigner/v1";
export const PQ_SIGNATURE_BYTES = 7856;
export const PQ_EXIT_NOTICE_SECONDS = 7 * 86_400;
export const PQ_EXIT_WINDOW_SECONDS = 7 * 86_400;
export const PQ_ACTION = { approve: 1, rotate: 2, cancelExit: 3 } as const;

/** The ownerless SLH-DSA verifier and the quantum canary the co-signer is built on, by chain (Aphrodel's own on 4663). */
export const PQ_VERIFIER: Record<number, Address> = {
  4663: "0xcCb1Aeda3349153f62e3Fc0B70748E72378D443d",
  46630: "0x620Fe419a9915875DCa491A434922724b1dd73D0",
};
export const PQ_CANARY: Record<number, Address> = {
  4663: "0x7b51f6e9CA836A1CCB36FcFc86B50824A99309D6",
  46630: "0xE8277102F8e1bB78B0B0F89F2B11883F21e0F677",
};

/** A Safe's standing with the co-signer, as GET /v1/pq/safes/:safe returns it. */
export interface PqSafeView {
  safe: Address;
  cosigner: Address;
  /** The SLH-DSA public key, or null when none is set. */
  key: `0x${string}` | null;
  isOwner: boolean;
  owners: Address[];
  threshold: number;
  /** True when no set of signatures reaching the threshold can leave the co-signer out. */
  guarded: boolean;
  rotations: number;
  exit: { number: number; readyAt: number; open: boolean } | null;
  canaryTripped: boolean;
}

export const pqCosignerAbi = [
  { type: "function", name: "CONTEXT", stateMutability: "view", inputs: [], outputs: [{ type: "bytes" }] },
  { type: "function", name: "EXIT_NOTICE", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
  { type: "function", name: "EXIT_WINDOW", stateMutability: "view", inputs: [], outputs: [{ type: "uint64" }] },
  { type: "function", name: "VERSION", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "verifier", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "canary", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "keyOf", stateMutability: "view", inputs: [{ name: "safe", type: "address" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "rotations", stateMutability: "view", inputs: [{ name: "safe", type: "address" }], outputs: [{ type: "uint64" }] },
  { type: "function", name: "exitAt", stateMutability: "view", inputs: [{ name: "safe", type: "address" }], outputs: [{ type: "uint64" }] },
  { type: "function", name: "exitCount", stateMutability: "view", inputs: [{ name: "safe", type: "address" }], outputs: [{ type: "uint64" }] },
  { type: "function", name: "exitOpen", stateMutability: "view", inputs: [{ name: "safe", type: "address" }], outputs: [{ type: "bool" }] },
  {
    type: "function",
    name: "message",
    stateMutability: "view",
    inputs: [{ name: "action", type: "uint8" }, { name: "safe", type: "address" }, { name: "subject", type: "bytes32" }],
    outputs: [{ type: "bytes" }],
  },
  { type: "function", name: "setKey", stateMutability: "nonpayable", inputs: [{ name: "key", type: "bytes32" }], outputs: [] },
  {
    type: "function",
    name: "rotateKey",
    stateMutability: "nonpayable",
    inputs: [{ name: "safe", type: "address" }, { name: "newKey", type: "bytes32" }, { name: "signature", type: "bytes" }],
    outputs: [],
  },
  { type: "function", name: "announceExit", stateMutability: "nonpayable", inputs: [{ name: "safe", type: "address" }], outputs: [] },
  {
    type: "function",
    name: "cancelExit",
    stateMutability: "nonpayable",
    inputs: [{ name: "safe", type: "address" }, { name: "signature", type: "bytes" }],
    outputs: [],
  },
  {
    type: "event",
    name: "KeySet",
    inputs: [{ name: "safe", type: "address", indexed: true }, { name: "key", type: "bytes32", indexed: false }],
  },
  {
    type: "event",
    name: "KeyRotated",
    inputs: [
      { name: "safe", type: "address", indexed: true },
      { name: "oldKey", type: "bytes32", indexed: false },
      { name: "newKey", type: "bytes32", indexed: false },
      { name: "rotation", type: "uint64", indexed: false },
    ],
  },
  {
    type: "event",
    name: "ExitAnnounced",
    inputs: [
      { name: "safe", type: "address", indexed: true },
      { name: "by", type: "address", indexed: true },
      { name: "number", type: "uint64", indexed: false },
      { name: "readyAt", type: "uint64", indexed: false },
    ],
  },
  {
    type: "event",
    name: "ExitCancelled",
    inputs: [{ name: "safe", type: "address", indexed: true }, { name: "number", type: "uint64", indexed: false }],
  },
] as const;
