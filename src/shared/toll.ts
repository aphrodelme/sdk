/** The user agent Aphrodel's toll check sends; `AI_CRAWLERS` in `@aphrodel/sdk/toll` lists it, so every toll charges it. */
export const TOLL_PROBE_AGENT = "AphrodelTollCheck/1.0 (+https://aphrodel.me/docs#crawler-toll)";

/** Crawler toll (release "crawler-toll"): what Aphrodel's toll check read from a site (`GET /v1/toll/probe`). */
export interface TollProbe {
  url: string;
  /** HTTP status the page answered the check's crawler request with. */
  status: number;
  /** A 402 Aphrodel's facilitator can settle: USDG on this chain, paid to an Aphrodel payment address. */
  ok: boolean;
  payTo: string | null;
  /** Price of one page in USDG atomic units (6 decimals), as the 402 asks. */
  amount: string | null;
  /** One sentence per thing that keeps the toll from being paid through Aphrodel. */
  problems: string[];
  checkedAt: string;
}
