import { decodeErrorResult, encodeFunctionData, getAddress, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { aphrodelPolicyModuleAbi } from "./shared";

/**
 * Policy preflight: what an agent is about to do, run against its session policy at the current block before anything is
 * signed. The steps are simulated together from the session signer (`eth_simulateV1`), so a top up counts toward the
 * day's cap before the payment that follows it. Nothing is signed or sent, and no key is needed: a merchant can preflight
 * a payer's signer too.
 */

const NATIVE = "0x0000000000000000000000000000000000000000" as Address;
/** where a simulated payment goes when no payee is given: it only has to leave the float */
const SINK = "0x000000000000000000000000000000000000dEaD" as Address;
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address to, uint256 amount) returns (bool)"]);

export type PreflightStep =
  /** move `amount` of a capped token from the account to the signer's float */
  | { kind: "topUp"; token: Address; amount: bigint }
  /** a call the account makes through the module (`execute`) */
  | { kind: "execute"; target: Address; data: Hex }
  /** an x402 payment of `amount` from the float to `payTo`; tops the float up first when it holds less */
  | { kind: "pay"; token: Address; amount: bigint; payTo?: Address };

export interface PreflightResult {
  step: number;
  kind: PreflightStep["kind"];
  ok: boolean;
  /** the module error name, or "target" when the called contract refused */
  reason: string | null;
  sentence: string;
}

export interface Allowance {
  token: Address;
  perTx: bigint;
  remainingToday: bigint;
  floatHeadroom: bigint;
  float: bigint;
}

export interface Preflight {
  ok: boolean;
  signer: Address;
  account: Address | null;
  agentId: bigint | null;
  results: PreflightResult[];
  /** per capped token, before the steps */
  allowance: Allowance[];
}

/** One sentence per refusal, from the module's own errors. */
const SENTENCES: Record<string, string> = {
  PerTxExceeded: "Refused: the amount is above this token's cap per payment.",
  DailyCapExceeded: "Refused: this would pass today's cap for this token.",
  FloatExceeded: "Refused: the float would hold more than its cap.",
  TokenNotAllowed: "Refused: the policy sets no cap for this token.",
  TargetNotAllowed: "Refused: the policy does not allow this contract and function.",
  ShortCalldata: "Refused: the call data is shorter than a function selector.",
  ZeroAmount: "Refused: the amount is zero.",
  NativeOutflow: "Refused: the call would send ETH, which the policy does not cap.",
  InexactTransfer: "Refused: the token moved a different amount than asked.",
  NotActive: "Refused: the session is paused or not active.",
  Expired: "Refused: the session has passed its end date.",
  NoSession: "Refused: this signer has no open session.",
  UnknownSigner: "Refused: this signer has no Aphrodel session.",
  NotInstalled: "Refused: the module is not installed on the account.",
  NotBound: "Refused: the agent is not bound to this account.",
};

function explain(data: Hex | undefined, kind: PreflightStep["kind"]): { reason: string; sentence: string } {
  if (data && data.length >= 10) {
    try {
      const e = decodeErrorResult({ abi: aphrodelPolicyModuleAbi, data });
      if (e.errorName === "ForbiddenTarget") return { reason: e.errorName, sentence: `Refused: calls to ${getAddress(e.args[0] as Address)} are never allowed.` };
      if (e.errorName === "ForbiddenSelector") return { reason: e.errorName, sentence: `Refused: function ${e.args[0] as Hex} is never allowed.` };
      return { reason: e.errorName, sentence: SENTENCES[e.errorName] ?? `Refused by the policy module (${e.errorName}).` };
    } catch {
      // not a module error: the target (or the token) refused
    }
  }
  return kind === "execute"
    ? { reason: "target", sentence: "The policy allows this call, but the target contract refused it." }
    : { reason: "target", sentence: "The token refused the transfer." };
}

/** Remaining today, float and headroom per capped token for a session signer. */
export async function allowanceOf(client: PublicClient, module: Address, signer: Address): Promise<{ account: Address; agentId: bigint; caps: Allowance[] } | null> {
  const [account, agentId] = await client.readContract({ address: module, abi: aphrodelPolicyModuleAbi, functionName: "signerOf", args: [signer] });
  if (account === NATIVE) return null;
  const policy = await client.readContract({ address: module, abi: aphrodelPolicyModuleAbi, functionName: "getPolicy", args: [account, agentId] });
  const caps: Allowance[] = [];
  for (const c of policy.caps) {
    const spent = await client.readContract({ address: module, abi: aphrodelPolicyModuleAbi, functionName: "spentToday", args: [account, agentId, c.token] });
    const float = c.token === NATIVE ? await client.getBalance({ address: signer }) : await client.readContract({ address: c.token, abi: erc20, functionName: "balanceOf", args: [signer] });
    caps.push({ token: c.token, perTx: c.perTx, remainingToday: c.perDay > spent ? c.perDay - spent : 0n, floatHeadroom: c.floatMax > float ? c.floatMax - float : 0n, float });
  }
  return { account, agentId, caps };
}

/** Runs the steps against the signer's session policy at the latest block. Nothing is signed or sent. */
export async function preflight(client: PublicClient, module: Address, signer: Address, steps: PreflightStep[]): Promise<Preflight> {
  if (steps.length === 0 || steps.length > 10) throw new Error("A preflight takes 1 to 10 steps.");
  const who = getAddress(signer);
  const al = await allowanceOf(client, module, who);
  if (!al) {
    return { ok: false, signer: who, account: null, agentId: null, allowance: [], results: [{ step: 0, kind: steps[0]!.kind, ok: false, reason: "UnknownSigner", sentence: SENTENCES.UnknownSigner! }] };
  }

  // each step becomes one or two calls from the signer; `owner` maps every call back to its step
  const calls: { to: Address; data: Hex }[] = [];
  const owner: number[] = [];
  const float = new Map(al.caps.map((c) => [c.token.toLowerCase(), c.float]));
  steps.forEach((s, i) => {
    if (s.kind === "topUp") {
      calls.push({ to: module, data: encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "topUp", args: [s.token, s.amount] }) });
      owner.push(i);
      float.set(s.token.toLowerCase(), (float.get(s.token.toLowerCase()) ?? 0n) + s.amount);
    } else if (s.kind === "execute") {
      calls.push({ to: module, data: encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "execute", args: [s.target, s.data] }) });
      owner.push(i);
    } else {
      const have = float.get(s.token.toLowerCase()) ?? 0n;
      if (have < s.amount) {
        calls.push({ to: module, data: encodeFunctionData({ abi: aphrodelPolicyModuleAbi, functionName: "topUp", args: [s.token, s.amount - have] }) });
        owner.push(i);
      }
      // the payment itself leaves the float, as the x402 settlement will
      calls.push({ to: s.token, data: encodeFunctionData({ abi: erc20, functionName: "transfer", args: [s.payTo ?? SINK, s.amount] }) });
      owner.push(i);
      float.set(s.token.toLowerCase(), have < s.amount ? 0n : have - s.amount);
    }
  });

  const [block] = await client.simulateBlocks({ blocks: [{ calls: calls.map((c) => ({ account: who, to: c.to, data: c.data })) }], validation: false });
  const failed = new Map<number, { reason: string; sentence: string }>();
  block!.calls.forEach((r, j) => {
    const i = owner[j]!;
    if (r.status === "failure" && !failed.has(i)) failed.set(i, explain(r.data as Hex | undefined, steps[i]!.kind));
  });

  const results: PreflightResult[] = steps.map((s, i) => {
    const f = failed.get(i);
    return f ? { step: i, kind: s.kind, ok: false, ...f } : { step: i, kind: s.kind, ok: true, reason: null, sentence: "Passes the policy at the current block." };
  });
  return { ok: results.every((r) => r.ok), signer: who, account: al.account, agentId: al.agentId, results, allowance: al.caps };
}
