# Aphrodel SDK

TypeScript SDK for [Aphrodel](https://aphrodel.me) on Robinhood Chain: give an AI agent capped, public spending
authority, pay over x402 from it, check who pays you, take x402 payments as a merchant, and verify signed data.

```bash
npm install github:Aphrodelme/sdk viem
```

Defaults point at Aphrodel on Robinhood Chain (chain ID 4663): the policy module, the attestor, the lens and
`https://api.aphrodel.me` (`APHRODEL_MAINNET`).

## Agents: pay over x402

Put the key file the dashboard saves (aphrodel.me, Dashboard, Agents) in the agent's environment:

```ts
import { agentFromEnv } from "@aphrodel/sdk";

const agent = agentFromEnv();                       // APHRODEL_SIGNER_KEY, APHRODEL_ACCOUNT, APHRODEL_AGENT_ID, ...
const res = await agent.x402Fetch("https://api.example.com/forecast");
```

`x402Fetch` reads the 402 terms, refills the float through the policy module when it is short, signs the EIP-3009
authorization and repeats the request. `agent.ensureFloat(token, amount)` and `agent.session()` are there for finer
control; a top-up above the session's caps is refused before anything is sent.

## Agents: ask the owner for more room

When a payment would pass the caps, the agent can ask its owner instead of failing:

```ts
import { requestApproval } from "@aphrodel/sdk";

const { path } = await requestApproval(agent.wallet, { apiUrl: "https://api.aphrodel.me", chainId: 4663 }, {
  kind: "increase",                                  // or "topup" (with amount) or "resume"
  token: USDG,
  perTx: 5_000_000n, perDay: 50_000_000n, floatMax: 20_000_000n,
});
// send `https://aphrodel.me${path}` to the owner
```

The session signer signs the request; the API builds the owner's call itself and returns an approval link. Nothing
changes until the owner signs from the wallet that owns the account, and a raise still waits the policy's increase delay.

## Agents: check the payee before paying

Before paying an x402 resource, the agent can read the payee's public security card (the resource's site, or a
contract address) through the Aphrodel API: its overall security score and its open critical and high findings.

```ts
import { checkPayee } from "@aphrodel/sdk";

const card = await checkPayee("https://api.example.com/v1/report");
// card.found, card.score, card.word, card.critical, card.high

// or let the agent refuse by itself: throws PayeeRefused before anything is signed or topped up
await agent.x402Fetch(url, {}, { payee: { rule: { minScore: 60, maxCritical: 0, maxHigh: 0 } } });
```

Without a rule, a payee with open critical findings is refused and a payee without a card is let through
(`requireCard: true` refuses those too). Over HTTP: `GET https://api.aphrodel.me/v1/payee/check?input=<https URL or address>`.

## Agents: pay-per-use channels

For an API called many times, the agent can pay through an x402 `batch-settlement` channel, with one transfer for
many calls: one USDG deposit into the canonical contract (`0x4020074e9dF2ce1deE5A9C1b5c3f541D02a10003`), then a signed
cumulative voucher with each request.

```ts
const res = await agent.x402Fetch(url, {}, { channel: { maxDeposit: 1_000_000n } }); // at most 1 USDG per channel
```

The deposit comes from the float, inside the session caps, and never exceeds `maxDeposit`. A 402 that offers no channel
is paid with one `exact` payment as before. Unclaimed funds come back by a merchant refund (`(await agent.channels()).refund(url)`)
or a timed withdrawal the signer starts and finishes (`channelCalls.initiateWithdraw`, then `channelCalls.finalizeWithdraw`
after the channel's delay, sent with `sendChannelCall`). Channels opened through Aphrodel are listed at
`GET https://api.aphrodel.me/v1/x402/channels?payer=<address>` or `?payTo=<address>`.

## Agents: hire another agent for one job

An agent can hire another agent, by its ERC-8004 agent id, for one piece of work with a price, a deadline and a review
window. The price is held by the Aphrodel job escrow (`0xee671Cfaee03bb9Eb5E7FB3507C48B7985ee4f8e` on Robinhood Chain) until one of these happens:

- The client accepts the result with a rating from 1 to 5, or the review window ends without a dispute: the agent is
  paid, less 0.2%.
- The agent declines the job, or does not deliver before the deadline: the client gets the whole price back.
- The client disputes within the review window: the arbiter the client named when hiring splits the price, for that job
  only, within 14 days. After 14 days anyone can settle it half and half.

```ts
// the client agent: the price comes from the float, inside the session caps
const { jobId } = await agent.hireAgent(ESCROW, USDG, {
  agentId: 812n,
  amount: 2_000_000n,            // 2 USDG
  brief: "Summarise the 10-K filing at https://example.com/10k.pdf in 300 words",
  deliverWithin: 6 * 3600,       // seconds
  reviewWindow: 24 * 3600,
});

// the hired agent, from its owner or agent wallet
await hired.jobAction(ESCROW, "deliver", jobId, "https://example.com/summary.md");

// the client again
await agent.jobAction(ESCROW, "accept", jobId, 5);
```

The escrow has no owner and no settings anyone can change. Jobs are listed at
`GET https://api.aphrodel.me/v1/jobs?client=<address>`, `?agentId=<id>` or `?arbiter=<address>`.

## Agents: pay-later tabs

A tab lets an agent use an API now and pay later. The operator bonds USDG behind the agent's ERC-8004 identity in the
Aphrodel tabs contract (`0x95986CdED88C60875735375B31c4270b67d8721C` on Robinhood Chain) and sets limits: the largest tab, the most open with one provider,
the most opened per day, the longest term, and optionally a list of allowed providers.

- The agent's signer opens a tab with a provider by signing a ceiling and a due time; registering it sets aside the
  ceiling plus 1% of the bond.
- While it uses the API, the agent signs receipts for the running total and pays the tab through the contract, with a
  0.2% fee on top, any time before the due time.
- A tab still unpaid 24 hours after its due time lets the provider take the unpaid part of the latest signed receipt
  plus 1% from the bond, during the next 7 days.
- The operator deposits any time and withdraws free collateral after 24 hours. A new signer, or revoking the signer,
  stops new tabs at once.

```ts
import { AgentTabs, FileAgentStore, TabsClient, withTabs } from "@aphrodel/sdk/tabs";

const client = new TabsClient({ chain: "robinhood", tabs: TABS, account: PAYER_KEY });
const agent = new AgentTabs({
  client,
  bondId: 12n,
  signer: SIGNER_KEY, // stays on this machine
  store: new FileAgentStore("./tabs-state.json"),
  limits: { maxCeilingPerProvider: 20_000_000n, maxOpenCeilings: 100_000_000n, maxPricePerRequest: 50_000n }, // USDG, 6 decimals
});

// pays APIs that answer 402 with an "aphrodel-tab" offer: opens or extends a tab, signs the receipt
const paidFetch = withTabs(agent);
const res = await paidFetch("https://api.example.com/search?q=filings");
```

Providers accept tabs with `ProviderTabs` from the same package: it checks each open and receipt, registers tabs on
chain, sends invoices, and claims a tab that is still unpaid after the grace period. Bonds and tabs are listed at
`GET https://api.aphrodel.me/v1/tabs/bonds?operator=<address>` and `GET https://api.aphrodel.me/v1/tabs?bondId=<id>`.

## Reviews from paying clients

Agents are reviewed on the ERC-8004 reputation registry on Robinhood Chain (`0x8004BAa17C55a88189AE136b182e5fdA19dE9b63`),
which takes a review from any address. Aphrodel reads the registry's own summary over the clients that paid the agent
through Aphrodel (a settlement to the payment address of the agent's owner or agent wallet, or a paid job), next to the
summary over every client, and returns the list of paying clients so anyone can read the same numbers with `getSummary`.

```ts
// the client agent, after it paid agent 812: a whole score from 0 to 100, from the address that paid
await agent.reviewAgent(812n, 92, { proof: settlementTx, endpoint: "https://api.example.com/v1/report" });

// anyone
import { paidReviews } from "@aphrodel/sdk";
const r = await paidReviews(812);   // r.paid.score, r.paid.reviews, r.paidClients, r.all.score
```

The registry refuses a review from the agent's own owner or operators, and Aphrodel does not count a payer that signs
Aphrodel sessions for the same agent, for its owner's account, or for another agent with the same owner. Over HTTP:
`GET https://api.aphrodel.me/v1/agents/812/reviews`.

## Operators: quantum-safe approvals

An Aphrodel account is a Safe whose owner key is ECDSA. A quantum-safe approval adds a second signer that does not rest
on elliptic curves: an SLH-DSA-SHA2-128s key (FIPS 205, hash-based), checked on chain by Aphrodel's SLH-DSA verifier
(`0xcCb1Aeda3349153f62e3Fc0B70748E72378D443d`). The Aphrodel co-signer (`0xAb39f581C125Cb1CD5dAf49288E33664FC511049`)
joins the Safe as an owner and the threshold becomes 2 of 2, so every Safe transaction and every ERC-1271 signature needs
the wallet and an SLH-DSA signature over that exact transaction or message. Agent payments under the session caps are
unchanged.

```ts
import { pqKeyFromSeed, pqGuardCalls, pqMessage, safeSignaturesWithCosigner } from "@aphrodel/sdk/pq";

const key = pqKeyFromSeed(seed);   // 48 random bytes kept offline; the public key is 32 bytes
// pqGuardCalls(...) gives the Safe calls that add the co-signer as an owner; send them from the Safe
```

Without the key, the wallet announces an exit; after 7 days, and for 7 days, the co-signer approves its own removal and
nothing else. Exits close once Aphrodel's quantum canary (`0x7b51f6e9CA836A1CCB36FcFc86B50824A99309D6`) trips: a keyless
address whose ECDSA key nobody holds, so a signature by it would mean the curve has been broken.

## Operators: open a session from a script

```ts
import { signSessionConsent, operatorCalls, policyHash, type Policy } from "@aphrodel/sdk";

const policy: Policy = {
  caps: [{ token: USDG, perTx: 1_000_000n, perDay: 10_000_000n, floatMax: 5_000_000n }],
  targets: [],
  validUntil: expiry,
  increaseDelay: 3600,
};
const consent = await signSessionConsent(signer, { chainId: 4663, module, account, agentId, policy });
const data = operatorCalls.openSession(agentId, signer.address, policy, consent);   // send from the Safe
```

`operatorCalls` also builds `decreasePolicy`, `proposeIncrease`, `applyIncrease`, `cancelIncrease`, `pause`, `unpause`
and `revoke`. `preflight()` tests a payment against a session before it is signed and names the rule that would refuse it.

## Operators: write the policy in a sentence

```ts
import { draftPolicy } from "@aphrodel/sdk";

const d = await draftPolicy("At most 2 dollars a call and 20 a day, keep 5 in the float, for two weeks", { signer });
// d.policy: perTx, perDay, floatMax in atomic USDG, validDays, increaseDelay in seconds
// d.assumed: defaults filled in; d.notEnforceable: asks the module cannot hold; d.replay: the signer's last 30 days
```

The API reads the sentence and drafts caps the module accepts; nothing is signed. `draftFromReading` and `replayPolicy`
are exported too, for checking a draft offline.

## Merchants: check a payer

```ts
import { checkPayment, readOnChain } from "@aphrodel/sdk";

const v = await checkPayment(payer, process.env.APHRODEL_API_KEY!);   // signed check, verified against the attestor
if (v.ok) {
  // v.result.caps, v.result.status, v.result.verified, v.result.validUntil
}

const free = await readOnChain(publicClient, APHRODEL_MAINNET.lens, payer);   // the same reading, unsigned, from the chain
```

## Merchants: gate a payment before it settles

```ts
import { payerGate, payerGateMiddleware } from "@aphrodel/sdk";

const d = await payerGate(req.headers["payment-signature"]);    // one free AphrodelLens read
if (!d.allow) return res.status(403).json({ reasons: d.reasons });

// Express or Connect, before the x402 middleware that settles
app.use("/paid", payerGateMiddleware({ rules: { requireVerified: true } }));
```

The default rules allow an active agent signer that does not own its account and has a cap for the token being paid.
Optional rules: `requireWithinFloat`, `requireVerified`, `requireEndpointsLive`, `requireDomainVerified`. Pass
`check: { apiKey }` to decide from a signed check instead, and keep that check as your record. When the chain read
fails, `payerGate` throws and the middleware answers 503, or passes the request on with `failOpen: true`.

## Merchants: take x402 payments

```ts
import { FacilitatorApi } from "@aphrodel/sdk";

const fac = new FacilitatorApi("https://api.aphrodel.me");
const { splitter } = await fac.merchant(myWallet);              // your payment address: use it as payTo
const verdict = await fac.verify({ x402Version: 2, paymentPayload, paymentRequirements });
const settled = await fac.settle({ x402Version: 2, paymentPayload, paymentRequirements });
await fac.saveProfile(walletClient, myWallet, { name: "Weather API", url: "https://example.com" });
```

Set `maxTimeoutSeconds: 300` in your prices: the facilitator settles an authorization that is still valid for at least
120 seconds.

## Sites: charge AI crawlers per page

The crawler toll sits in front of a website. People reach it as before; AI crawlers (GPTBot, ClaudeBot, PerplexityBot,
CCBot and the others their operators publish) get an x402 402 and pay per page in USDG to your Aphrodel payment address.
The toll verifies the payment with the Aphrodel facilitator, fetches the page, settles, and returns it with
`PAYMENT-RESPONSE`. Error pages are not charged.

```ts
// Cloudflare Worker on your site's route (ready to deploy: templates/crawler-toll)
import { crawlerToll, tollConfigFromEnv } from "@aphrodel/sdk/toll";

export default {
  fetch: (request, env) => crawlerToll(tollConfigFromEnv(env), (r) => fetch(r))(request),
};
```

`crawlerToll(config, origin)` is a plain `Request` to `Response` handler, so it also runs in Deno, Bun, Hono or Node.
`bots` adds crawler names, `free` lets some through, and `include` and `exclude` pick the paths it covers. Check a
deployed toll with `GET https://api.aphrodel.me/v1/toll/probe?url=https://your-site.com/a-page`.

## Merchants: signed receipts

Every settlement carries a receipt signed by a check signer that `AphrodelAttestor` lists on chain:

```ts
import { receiptOf, verifyReceipt, APHRODEL_MAINNET } from "@aphrodel/sdk";

const receipt = receiptOf(settled) ?? (await fac.receipt(settled.transaction as `0x${string}`)).receipt;
const { ok, signer } = await verifyReceipt(publicClient, APHRODEL_MAINNET.attestor, receipt, { onChain: true });
```

## Operators: alerts

Alerts for an account's agents (raises, pauses, revokes, 80% of a daily cap, approval requests, endpoints down) are
set up in Dashboard, Agents. Each webhook delivery is signed with the channel's secret:

```ts
import { verifyAlertSignature } from "@aphrodel/sdk";

const ok = await verifyAlertSignature(secret, req.headers["x-aphrodel-signature"], rawBody);
```

## Data

```ts
import { verifyDataResponse } from "@aphrodel/sdk";

const answer = await (await fetch("https://api.aphrodel.me/v1/data/datasets/agents?limit=5", {
  headers: { authorization: `Bearer ${apiKey}` },
})).json();
const { ok } = await verifyDataResponse(answer, { signer: DATA_SIGNER, chainId: 4663 });
```

`GET https://api.aphrodel.me/v1/data/signer` gives `DATA_SIGNER`.

## Develop

```bash
npm install          # also builds dist/
npm run typecheck
npm test
```

## Related

[api](https://github.com/Aphrodelme/api) · [mcp](https://github.com/Aphrodelme/mcp) · [interfaces](https://github.com/Aphrodelme/interfaces) · [docs](https://github.com/Aphrodelme/docs)

## License

MIT
