/**
 * Quantum-safe approvals (release "pq-approvals", update 18): keys and signatures for AphrodelPqCosigner, the
 * SLH-DSA-SHA2-128s (FIPS 205) co-signer that sits in an operator's Safe as an owner. The secret key never leaves the
 * caller; a signature takes a few seconds (SLH-DSA-128s is built for small, conservative signatures, not speed).
 */
import { slh_dsa_sha2_128s as slh } from "@noble/post-quantum/slh-dsa.js";
import {
  bytesToHex,
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getAddress,
  hexToBytes,
  keccak256,
  numberToHex,
  pad,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { PQ_ACTION, PQ_CONTEXT, PQ_SIGNATURE_BYTES, pqCosignerAbi } from "./shared";

export { PQ_ACTION, PQ_CONTEXT, PQ_SIGNATURE_BYTES, PQ_VERIFIER, PQ_CANARY, pqCosignerAbi, type PqSafeView } from "./shared";

const safeOwnerAbi = parseAbi([
  "function addOwnerWithThreshold(address owner, uint256 threshold)",
  "function removeOwner(address prevOwner, address owner, uint256 threshold)",
]);
const SENTINEL: Address = "0x0000000000000000000000000000000000000001";
const ZERO: Address = "0x0000000000000000000000000000000000000000";

export interface PqKey {
  /** PK.seed (16 bytes) || PK.root (16 bytes): what the co-signer stores. */
  publicKey: Hex;
  /** FIPS 205 slh_sign with the co-signer's context, deterministic. A few seconds. */
  sign(message: Uint8Array): Hex;
}

/** The key for a 48-byte seed (keep the seed secret and offline; it is the whole key). */
export function pqKeyFromSeed(seed: Uint8Array | Hex): PqKey {
  const s = typeof seed === "string" ? hexToBytes(seed) : seed;
  if (s.length !== 48) throw new Error("An SLH-DSA-SHA2-128s seed is 48 bytes.");
  const { publicKey, secretKey } = slh.keygen(s);
  const context = new TextEncoder().encode(PQ_CONTEXT);
  return {
    publicKey: bytesToHex(publicKey),
    sign: (message) => bytesToHex(slh.sign(message, secretKey, { context, extraEntropy: false })),
  };
}

/** Checks a co-signer signature off chain (what the on-chain verifier will say). */
export function pqVerify(publicKey: Hex, message: Uint8Array, signature: Hex): boolean {
  return slh.verify(hexToBytes(signature), message, hexToBytes(publicKey), { context: new TextEncoder().encode(PQ_CONTEXT) });
}

/** A new random seed and its key. */
export function pqGenerateKey(): { seed: Hex; key: PqKey } {
  const seed = crypto.getRandomValues(new Uint8Array(48));
  return { seed: bytesToHex(seed), key: pqKeyFromSeed(seed) };
}

export interface PqTarget {
  chainId: number;
  cosigner: Address;
  safe: Address;
}

/** The 105 bytes the key signs: action || chainId || cosigner || safe || subject (AphrodelPqCosigner.message). */
export function pqMessage(t: PqTarget, action: number, subject: Hex): Uint8Array {
  return hexToBytes(
    encodePacked(["uint8", "uint256", "address", "address", "bytes32"], [action, BigInt(t.chainId), t.cosigner, t.safe, pad(subject, { size: 32 })]),
  );
}

/** Co-signs a Safe transaction hash or Safe message hash. */
export function pqApprove(key: PqKey, t: PqTarget, safeHash: Hex): Hex {
  return key.sign(pqMessage(t, PQ_ACTION.approve, safeHash));
}

/** Authorizes `newKey` in place of the current key (`rotation` is the co-signer's `rotations(safe)`). */
export function pqRotation(key: PqKey, t: PqTarget, newKey: Hex, rotation: bigint): Hex {
  return key.sign(pqMessage(t, PQ_ACTION.rotate, keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint64" }], [newKey, rotation]))));
}

/** Cancels the pending exit, by its number (the co-signer's `exitCount(safe)`). */
export function pqCancelExit(key: PqKey, t: PqTarget, exitNumber: bigint): Hex {
  return key.sign(pqMessage(t, PQ_ACTION.cancelExit, numberToHex(exitNumber, { size: 32 })));
}

export interface SafeTx {
  to: Address;
  value: bigint;
  data: Hex;
  operation: 0 | 1;
  safeTxGas: bigint;
  baseGas: bigint;
  gasPrice: bigint;
  gasToken: Address;
  refundReceiver: Address;
  nonce: bigint;
}

/** What the exit path takes as the co-signer's "signature": the transaction itself, for the co-signer to check. */
export function pqExitSignature(tx: SafeTx): Hex {
  return encodeAbiParameters(
    [
      { type: "address" }, { type: "uint256" }, { type: "bytes" }, { type: "uint8" }, { type: "uint256" },
      { type: "uint256" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint256" },
    ],
    [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce],
  );
}

/**
 * The `signatures` bytes of a Safe transaction: each ECDSA owner's 65-byte signature and the co-signer's contract
 * signature (r = its address, s = offset of its data, v = 0, then the data), sorted by owner address as the Safe needs.
 */
export function safeSignaturesWithCosigner(ecdsa: { owner: Address; signature: Hex }[], cosigner: Address, cosignature: Hex): Hex {
  const parts = [
    ...ecdsa.map((e) => ({ owner: getAddress(e.owner), static: e.signature, contract: false })),
    { owner: getAddress(cosigner), static: "0x" as Hex, contract: true },
  ].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1));
  for (const p of parts) if (!p.contract && hexToBytes(p.static).length !== 65) throw new Error("An owner signature is 65 bytes.");
  const offset = BigInt(parts.length * 65);
  const statics = parts.map((p) => (p.contract ? concat([pad(p.owner.toLowerCase() as Hex, { size: 32 }), numberToHex(offset, { size: 32 }), "0x00"]) : p.static));
  const len = BigInt(hexToBytes(cosignature).length);
  return concat([...statics, numberToHex(len, { size: 32 }), cosignature]);
}

/** The two Safe transactions that put the co-signer in: setKey (to the co-signer), then the co-signer as an owner with
 *  every owner required. Both are signed by the current owners alone; after the second, the key is needed too. */
export function pqGuardCalls(cosigner: Address, safe: Address, publicKey: Hex, ownerCount: number): { to: Address; data: Hex }[] {
  return [
    { to: cosigner, data: encodeFunctionData({ abi: pqCosignerAbi, functionName: "setKey", args: [publicKey] }) },
    { to: safe, data: encodeFunctionData({ abi: safeOwnerAbi, functionName: "addOwnerWithThreshold", args: [cosigner, BigInt(ownerCount + 1)] }) },
  ];
}

/** The Safe transaction that takes the co-signer out (co-signed, or on the exit path after the notice). `owners` is
 *  the Safe's getOwners() order. */
export function pqRemoveCall(cosigner: Address, safe: Address, owners: Address[], newThreshold: number): { to: Address; data: Hex } {
  const i = owners.findIndex((o) => getAddress(o) === getAddress(cosigner));
  if (i < 0) throw new Error("The co-signer is not an owner of this Safe.");
  const prev = i === 0 ? SENTINEL : getAddress(owners[i - 1]!);
  return { to: safe, data: encodeFunctionData({ abi: safeOwnerAbi, functionName: "removeOwner", args: [prev, cosigner, BigInt(newThreshold)] }) };
}

/** A plain Safe call (no value unless given, no refund fields) at `nonce`. */
export function plainSafeTx(to: Address, data: Hex, nonce: bigint, value = 0n): SafeTx {
  return { to, value, data, operation: 0, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: ZERO, refundReceiver: ZERO, nonce };
}

/** True when a signature is the co-signer's size (used to tell a co-signature from an exit-path transaction). */
export const isPqSignature = (sig: Hex) => hexToBytes(sig).length === PQ_SIGNATURE_BYTES;
