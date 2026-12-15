# Aphrodel crawler toll

A Cloudflare Worker that charges AI crawlers per page in USDG on Robinhood Chain and lets people through. Payments
settle through Aphrodel's x402 facilitator to your Aphrodel payment address; you forward them to your wallet from
aphrodel.me/merchants.

1. Create your payment address once on https://aphrodel.me/merchants (any wallet can send that transaction for you).
2. Set `APHRODEL_MERCHANT` to your wallet and `APHRODEL_TOLL_PRICE` to the price of one page in `wrangler.toml`, and
   point `routes` at your site.
3. `npm install`, then `npx wrangler deploy`.
4. Check it from https://aphrodel.me/merchants: "Check my toll" requests one page as a crawler and reads the 402.

What a crawler sees: `402 Payment Required` with a `PAYMENT-REQUIRED` header (x402 v2, scheme `exact`, network
`eip155:4663`, asset USDG). It pays by retrying with `PAYMENT-SIGNATURE`; the Worker verifies the payment with the
facilitator, fetches your page, settles, and returns the page with `PAYMENT-RESPONSE`. Error pages are not charged.

Without a Worker: `crawlerToll(config, origin)` from `@aphrodel/sdk/toll` is a plain fetch handler, so it also runs in
Deno, Bun, Hono or any Node server that speaks `Request` and `Response`.
