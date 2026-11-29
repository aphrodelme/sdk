import { describe, expect, it } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { APHRODEL_MAINNET, agentFromEnv } from "../src/quick";

describe("agentFromEnv", () => {
  const key = generatePrivateKey();

  it("defaults to Robinhood Chain and asks for the module until a deployment is recorded", () => {
    if (!APHRODEL_MAINNET.module) {
      expect(() => agentFromEnv({ APHRODEL_SIGNER_KEY: key })).toThrow(/APHRODEL_MODULE/);
    }
    const agent = agentFromEnv({ APHRODEL_SIGNER_KEY: key, APHRODEL_MODULE: APHRODEL_MAINNET.module ?? "0x0000000000000000000000000000000000000001" });
    expect(agent.signer).toBe(privateKeyToAccount(key).address);
    expect(agent.publicClient.chain?.id).toBe(4663);
    // the default must be an endpoint that publishes transactions: the agent sends its own top-ups
    expect(APHRODEL_MAINNET.rpcUrl).not.toContain("blockmachine");
    expect((agent.wallet.transport as { url?: string }).url).toBe(APHRODEL_MAINNET.rpcUrl);
    expect(agent.wallet.chain?.rpcUrls.default.http).toEqual([APHRODEL_MAINNET.rpcUrl]);
  });

  it("takes the chain, RPC and module from the key file on another network", () => {
    const agent = agentFromEnv({ APHRODEL_SIGNER_KEY: key, APHRODEL_CHAIN_ID: "46630", APHRODEL_RPC_URL: "http://127.0.0.1:8545", APHRODEL_MODULE: "0x0000000000000000000000000000000000000001" });
    expect(agent.publicClient.chain?.id).toBe(46630);
    expect((agent.wallet.transport as { url?: string }).url).toBe("http://127.0.0.1:8545");
    expect(agent.module).toBe("0x0000000000000000000000000000000000000001");
  });

  it("says what is missing in plain words", () => {
    expect(() => agentFromEnv({})).toThrow(/APHRODEL_SIGNER_KEY/);
    expect(() => agentFromEnv({ APHRODEL_SIGNER_KEY: "0x12" })).toThrow(/APHRODEL_SIGNER_KEY/);
    // no default module away from 4663: a wrong one would top up from nowhere
    expect(() => agentFromEnv({ APHRODEL_SIGNER_KEY: key, APHRODEL_CHAIN_ID: "46630" })).toThrow(/APHRODEL_MODULE/);
    expect(() => agentFromEnv({ APHRODEL_SIGNER_KEY: key, APHRODEL_CHAIN_ID: "abc" })).toThrow(/APHRODEL_CHAIN_ID/);
  });
});
