/**
 * Pay-later tabs on AphrodelTabs (`@aphrodel/sdk/tabs`, Node only: the stores use node:fs and node:sqlite). An operator
 * bonds USDG behind an ERC-8004 agent; `AgentTabs` opens tabs with providers and signs cumulative receipts;
 * `ProviderTabs` checks and stores them, registers tabs on chain and runs the keeper; `TabsClient` reads and writes the
 * contract. The contract address is always passed in: `new TabsClient({ chain: "robinhood", tabs: "0x..." })`.
 */
export { TabsClient, type Caps, type TabsClientOptions } from "./client";
export { AgentTabs, AgentLimitError, type AgentLimits, type AgentTabsOptions } from "./agent";
export { ProviderTabs, type AcceptResult, type KeeperAction, type ProviderTabsOptions } from "./provider";
export * from "./stores";
export { parseUsdg, parseTerm } from "./units";
export { withTabs, type TabsFetchOptions } from "./fetch";
export {
  BPS,
  caip2,
  chainFor,
  feeFor,
  hashOpenTab,
  hashReceipt,
  OPEN_TAB_TYPES,
  payoutFor,
  RECEIPT_TYPES,
  reservationFor,
  tabErrorMessage,
  tabIdOf,
  tabsChainInfo,
  tabsDomain,
  TAB_ERROR_MESSAGES,
  TAB_MCP_META,
  TABS_CHAINS,
  TABS_DOMAIN_NAME,
  TABS_DOMAIN_VERSION,
  type OpenTabMessage,
  type OpenTabWire,
  type TabErrorContext,
  type TabInvoice,
  type TabMode,
  type TabPayloadBody,
  type TabPaymentPayload,
  type TabPaymentRequired,
  type TabRequirements,
  type TabResource,
  type TabsChainInfo,
  type TabsChainKey,
  type TabsDomain,
  type TabSettlement,
} from "./core";
// Contract constants, the ABI and the x402 header helpers, so the subpath works without @aphrodel/shared.
export {
  aphrodelTabsAbi,
  decodeHeader,
  encodeHeader,
  HEADER_REQUIRED,
  HEADER_RESPONSE,
  HEADER_SIGNATURE,
  TAB_SCHEME,
  TAB_STATUS,
  TABS_CLAIM_WINDOW_SECONDS,
  TABS_FEE_BPS,
  TABS_GRACE_SECONDS,
  TABS_MAX_TERM_SECONDS,
  TABS_MIN_TERM_SECONDS,
  TABS_PENALTY_BPS,
  TABS_WITHDRAW_COOLDOWN_SECONDS,
  type TabStatusName,
} from "../shared";
