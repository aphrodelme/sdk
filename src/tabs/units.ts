import { parseUnits } from "viem";

/** "0.002" to 2000n (USDG, 6 decimals). Bigints pass through. */
export function parseUsdg(v: string | bigint): bigint {
  return typeof v === "bigint" ? v : parseUnits(v, 6);
}

/** "7d", "12h", "90m" or seconds. */
export function parseTerm(v: string | number): number {
  if (typeof v === "number") return v;
  const m = /^(\d+)\s*([dhms])$/.exec(v.trim());
  if (!m) throw new Error(`Bad term "${v}": use 7d, 12h, 90m or seconds.`);
  return Number(m[1]) * { d: 86_400, h: 3_600, m: 60, s: 1 }[m[2] as "d" | "h" | "m" | "s"];
}
