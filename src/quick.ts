/**
 * Entry points that need almost no configuration: an agent built from the key file the Operator page saves, and a
 * merchant's check of a payer in one call. Aphrodel's own addresses on Robinhood Chain are the defaults.
 */
import { createPublicClient, createWalletClient, defineChain, getAddress, http, isAddress, type Account, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { robinhoodChain } from "./shared";
import { AgentClient, AphrodelApi, verifyCheck } from "./core";

/**
 * Aphrodel on Robinhood Chain 4663: the defaults for `agentFromEnv` and `checkPayment`. The RPC is one that publishes
 * transactions, since an agent sends its own top-ups.
 */
export const APHRODEL_MAINNET = {
  chainId: 4663,
  rpcUrl: "https://robinhood-rpc.publicnode.com",
  apiUrl: "https://api.aphrodel.me",
  module: "0x3F496403EDa144Bc6506cbf95c763F2cc6FE577A",
  attestor: "0x96Fa1422B5f03cA038b71a4320A8F821F00aF97d",
  lens: "0xe76aEC51f2e5f8a9919D7B2Bd11FdB2Aba71F752",
} as const satisfies { chainId: 4663; rpcUrl: string; apiUrl: string; module: Address; attestor: Address; lens: Address };

type Env = Record<string, string | undefined>;
const processEnv = (): Env => (globalThis as { process?: { env?: Env } }).process?.env ?? {};
const chainFor = (chainId: number, rpcUrl: string) =>
  defineChain({ id: chainId, name: chainId === robinhoodChain.id ? robinhoodChain.name : `Chain ${chainId}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });

/**
 * The agent's client from environment variables, as written by the key file of the Operator page. Only
 * `APHRODEL_SIGNER_KEY` is required; `APHRODEL_CHAIN_ID`, `APHRODEL_RPC_URL` and `APHRODEL_MODULE` default to Aphrodel on
 * Robinhood Chain.
 */
export function agentFromEnv(env: Env = processEnv()): AgentClient {
  const key = env.APHRODEL_SIGNER_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("APHRODEL_SIGNER_KEY should hold the signer key from your Aphrodel key file (0x plus 64 hex characters).");
  const chainId = Number(env.APHRODEL_CHAIN_ID ?? APHRODEL_MAINNET.chainId);
  if (!Number.isInteger(chainId) || chainId <= 0) throw new Error("APHRODEL_CHAIN_ID expects a positive chain ID, for example 4663.");
  const rpcUrl = env.APHRODEL_RPC_URL || APHRODEL_MAINNET.rpcUrl;
  const module = env.APHRODEL_MODULE || (chainId === APHRODEL_MAINNET.chainId ? APHRODEL_MAINNET.module : undefined);
  if (!module || !isAddress(module)) throw new Error("APHRODEL_MODULE should be the address of the Aphrodel policy module on this chain.");
  const chain = chainFor(chainId, rpcUrl);
  const wallet = createWalletClient({ chain, transport: http(rpcUrl), account: privateKeyToAccount(key as Hex) }) as WalletClient & { account: Account };
  return new AgentClient(wallet, createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient, getAddress(module));
}

/**
 * A merchant's whole check in one call: asks the check service about `payer`, then verifies the signed answer against
 * the attestor on-chain. `ok` is true only for a valid, current answer about this payer. Defaults to Aphrodel on
 * Robinhood Chain; pass `apiUrl`, `attestor` and `publicClient` (or `rpcUrl`) for another network.
 */
export async function checkPayment(
  payer: Address,
  apiKey: string,
  opts: { apiUrl?: string; attestor?: Address; rpcUrl?: string; publicClient?: PublicClient } = {},
) {
  const rpcUrl = opts.rpcUrl ?? APHRODEL_MAINNET.rpcUrl;
  const publicClient = opts.publicClient ?? (createPublicClient({ chain: chainFor(APHRODEL_MAINNET.chainId, rpcUrl), transport: http(rpcUrl) }) as PublicClient);
  const res = await new AphrodelApi(opts.apiUrl ?? APHRODEL_MAINNET.apiUrl, apiKey).checkPayer(payer);
  const attestor = opts.attestor ?? APHRODEL_MAINNET.attestor;
  if (!attestor) throw new Error("Provide the Aphrodel attestor address for this network.");
  return verifyCheck(publicClient, attestor, res, { payer });
}
