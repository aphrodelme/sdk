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

For an API called many times, the agent can pay through an x402 `batch-settlement` channel instead of one transfer per
call: one USDG deposit into the canonical contract (`0x4020074e9dF2ce1deE5A9C1b5c3f541D02a10003`), then a signed
cumulative voucher with each request.

```ts
const res = await agent.x402Fetch(url, {}, { channel: { maxDeposit: 1_000_000n } }); // at most 1 USDG per channel
```

The deposit comes from the float, inside the session caps, and never exceeds `maxDeposit`. A 402 that offers no channel
is paid with one `exact` payment as before. Unclaimed funds come back by a merchant refund (`(await agent.channels()).refund(url)`)
or a timed withdrawal the signer starts and finishes (`channelCalls.initiateWithdraw`, then `channelCalls.finalizeWithdraw`
after the channel's delay, sent with `sendChannelCall`). Channels opened through Aphrodel are listed at
`GET https://api.aphrodel.me/v1/x402/channels?payer=<address>` or `?payTo=<address>`.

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
