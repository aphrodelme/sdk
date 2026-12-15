import { readFileSync } from "node:fs";
import { concat, getAddress, hexToBytes, keccak256, numberToHex, pad, slice, toHex, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { plainSafeTx, pqExitSignature, pqGuardCalls, pqKeyFromSeed, pqMessage, pqRemoveCall, pqVerify, safeSignaturesWithCosigner } from "../src/pq";

const vectors = JSON.parse(readFileSync(new URL("./vectors/pq-cosigner-vectors.json", import.meta.url), "utf8")) as {
  publicKey: Hex;
  approve: { message: Hex; signature: Hex };
  cancelExit: { message: Hex; signature: Hex };
};

describe("@aphrodel/sdk/pq", () => {
  it("builds the co-signer's 105-byte message exactly as the contract does", () => {
    const m = vectors.approve.message;
    const target = { chainId: 31337, cosigner: getAddress(slice(m, 33, 53)), safe: getAddress(slice(m, 53, 73)) };
    expect(toHex(pqMessage(target, 1, slice(m, 73, 105)))).toBe(m);
    expect(toHex(pqMessage(target, 3, numberToHex(1n, { size: 32 })))).toBe(vectors.cancelExit.message);
  });

  it("derives the vector key from its seed and signs what the real verifier accepted", () => {
    const seed = hexToBytes(keccak256(toHex("aphrodel pq vector seed"))).slice(0, 32);
    const key = pqKeyFromSeed(new Uint8Array([...seed, ...seed.slice(0, 16)]));
    expect(key.publicKey).toBe(vectors.publicKey);
    expect(pqVerify(vectors.publicKey, hexToBytes(vectors.approve.message), vectors.approve.signature)).toBe(true);
    expect(pqVerify(vectors.publicKey, hexToBytes(vectors.cancelExit.message), vectors.approve.signature)).toBe(false);
  });

  it("refuses a seed of the wrong size", () => {
    expect(() => pqKeyFromSeed(new Uint8Array(32))).toThrow("48 bytes");
  });

  it("encodes Safe signatures sorted by owner, the co-signer as a contract signature", () => {
    const low = "0x1000000000000000000000000000000000000001" as Address;
    const high = "0xf000000000000000000000000000000000000001" as Address;
    const ecdsa = concat([pad("0xaa", { size: 32 }), pad("0xbb", { size: 32 }), "0x1b"]);
    const cosig = toHex(new Uint8Array(7856).fill(7));
    // co-signer lower than the owner: contract part first
    const a = safeSignaturesWithCosigner([{ owner: high, signature: ecdsa }], low, cosig);
    expect(slice(a, 0, 32)).toBe(pad(low.toLowerCase() as Hex, { size: 32 }));
    expect(BigInt(slice(a, 32, 64))).toBe(130n);
    expect(slice(a, 64, 65)).toBe("0x00");
    expect(slice(a, 65, 130)).toBe(ecdsa);
    expect(BigInt(slice(a, 130, 162))).toBe(7856n);
    expect(slice(a, 162)).toBe(cosig);
    // owner lower: ECDSA first
    const b = safeSignaturesWithCosigner([{ owner: low, signature: ecdsa }], high, cosig);
    expect(slice(b, 0, 65)).toBe(ecdsa);
    expect(slice(b, 65, 97)).toBe(pad(high.toLowerCase() as Hex, { size: 32 }));
    expect(() => safeSignaturesWithCosigner([{ owner: low, signature: "0x01" }], high, cosig)).toThrow("65 bytes");
  });

  it("puts the co-signer in with every owner required, and takes it out after its predecessor", () => {
    const cos = "0x00000000000000000000000000000000000000c0" as Address;
    const safe = "0x00000000000000000000000000000000000005af" as Address;
    const [set, add] = pqGuardCalls(cos, safe, vectors.publicKey, 1);
    expect(set!.to).toBe(cos);
    expect(slice(set!.data, 4)).toBe(vectors.publicKey);
    expect(add!.to).toBe(safe);
    expect(BigInt(slice(add!.data, 36, 68))).toBe(2n);
    const owner = "0x00000000000000000000000000000000000000a1" as Address;
    const rmFirst = pqRemoveCall(cos, safe, [cos, owner], 1);
    expect(getAddress(slice(rmFirst.data, 16, 36))).toBe(getAddress("0x0000000000000000000000000000000000000001"));
    const rmSecond = pqRemoveCall(cos, safe, [owner, cos], 1);
    expect(getAddress(slice(rmSecond.data, 16, 36))).toBe(getAddress(owner));
    expect(() => pqRemoveCall(cos, safe, [owner], 1)).toThrow("not an owner");
  });

  it("carries the whole transaction on the exit path", () => {
    const tx = plainSafeTx("0x00000000000000000000000000000000000005af", "0xf8dc5dd9", 4n);
    const enc = pqExitSignature(tx);
    expect(BigInt(slice(enc, 288, 320))).toBe(4n); // nonce, the tenth head word
    expect(hexToBytes(enc).length).toBeGreaterThanOrEqual(320);
  });
});
