/**
 * Aphrodel SDK: capped, public spending authority for AI agents on Robinhood Chain, signed payer checks for merchants,
 * the x402 facilitator and signed data.
 */
import type { Chain } from "viem";
import { robinhoodChain as robinhoodChainDefinition } from "./shared";

/** Robinhood Chain (4663), typed as a plain viem `Chain`. */
export const robinhoodChain: Chain = robinhoodChainDefinition;

export {
  // operator
  operatorCalls,
  signSessionConsent,
  policyHash,
  agentWalletDigest,
  type Policy,
  type TokenCap,
  type Target,
  // agent
  AgentClient,
  // payer checks
  AphrodelApi,
  verifyCheck,
  parseCheck,
  readOnChain,
  type CheckResponse,
  // merchants: x402 facilitator and payment addresses
  FacilitatorApi,
  facilitatorCalls,
  signPermit2Payment,
  type MerchantView,
  type SupportedKind,
  type SettlementResponse,
} from "./core";
// signed receipts of x402 settlements, and signed alert webhooks
export { verifyReceipt } from "./receipts";
export { verifyAlertSignature } from "./alerts";
export { agentFromEnv, checkPayment, APHRODEL_MAINNET } from "./quick";
// agent asks, owner approves
export { requestApproval, type RequestInput } from "./requests";
// merchants: decide whether to serve an x402 payment from the payer's Aphrodel reading
export {
  payerGate,
  payerGateMiddleware,
  judgePayer,
  paymentFacts,
  type PayerDecision,
  type PayerGateOptions,
  type PayerReading,
  type PayerRules,
  type PaymentFacts,
} from "./gate";
// agents: read the payee's public card before paying
export { checkPayee, guardPayee, PayeeRefused, APHRODEL_API, type PayeeGuard } from "./payee";
// sites: charge AI crawlers per page in USDG; also `@aphrodel/sdk/toll`
export { crawlerToll, tollConfigFromEnv, isAiCrawler, tollCovers, usdgUnits, AI_CRAWLERS, TOLL_PROBE_AGENT_UA, type TollConfig } from "./toll";
// agents: hire another agent for one job, paid through the job escrow
export { hireTerms, openJob, jobCalls, sendJobCall, type HireOptions, type JobAction } from "./jobs";
// agents: review an agent you paid; anyone: read an agent's score from paying clients
export { reviewCall, sendReview, paidReviews, type ReviewOptions } from "./reviews";
// agents: pay x402 batch-settlement resources from one deposit and a voucher per call
export { ChannelPayer, channelCalls, channelDeposit, sendChannelCall, DEFAULT_MAX_CHANNEL_DEPOSIT, MIN_CHANNEL_DEPOSIT, type ChannelOptions } from "./channels";
// operators: a policy from one sentence, replayed over the signer's last 30 days
export { draftPolicy } from "./policy-draft";
export { draftFromReading, replay as replayPolicy, POLICY_SENTENCE_MAX, type PolicyDraftResponse, type DraftPolicy, type PolicyReplay, type ReplayItem } from "./shared";
export { preflight, allowanceOf, type PreflightStep, type PreflightResult, type Preflight, type Allowance } from "./preflight";
export {
  aphrodelPolicyModuleAbi,
  aphrodelAttestorAbi,
  aphrodelLensAbi,
  iMerchantSplitterAbi,
  iMerchantSplitterFactoryAbi,
  x402Permit2ProxyAbi,
  iDataProviderRegistryAbi,
  CHECK_VERSIONS,
  SessionStatus,
  AccountKind,
  HEADER_REQUIRED,
  HEADER_SIGNATURE,
  HEADER_RESPONSE,
  X402_VERSION,
  encodeHeader,
  decodeHeader,
  caip2,
  // data
  DATA_DATASETS,
  DATA_CATALOG,
  dataDomain,
  dataResponseTypes,
  dataRecordsHash,
  dataQueryHash,
  verifyDataResponse,
  type DatasetId,
  type DataResponse,
  type DataRecord,
  type DataCatalogResponse,
  type DataProvidersResponse,
  type DataProviderView,
  type DataPaymentRequirements,
  type DataPricing,
  type CheckResult,
  type CheckResultV2,
  type CheckVersion,
  type TokenView,
  type PaymentRequired,
  type PaymentRequirements,
  type PaymentPayload,
  type PublicPaymentRequirements,
  type PublicPaymentPayload,
  type FacilitatorRequest,
  type VerifyResponse,
  type Resource,
  RECEIPT_EXTENSION,
  RECEIPT_DOMAIN,
  RECEIPT_TYPES,
  receiptOf,
  receiptSigner,
  isReceipt,
  type SignedReceipt,
  type ReceiptPayload,
  type ReceiptResponse,
  ALERT_EVENTS,
  ALERT_SIGNATURE_HEADER,
  ALERT_DELIVERY_HEADER,
  ALERT_SIGNATURE_TOLERANCE_S,
  type AlertEvent,
  type AlertPayload,
  payeeInput,
  payeeVerdict,
  DEFAULT_PAYEE_RULE,
  type PayeeCheck,
  type PayeeRule,
  type PayeeVerdict,
  BATCH_SETTLEMENT,
  BATCH_SETTLEMENT_SCHEME,
  batchSettlementAbi,
  type ChannelView,
  type ChannelConfigView,
  TOLL_PROBE_AGENT,
  type TollProbe,
  jobEscrowAbi,
  jobIdOf,
  IDENTITY_REGISTRY,
  JOB_STATUS,
  type JobTerms,
  type JobView,
  type JobStatus,
  REPUTATION_REGISTRY,
  PAID_REVIEW_TAG,
  reputationRegistryAbi,
  isReviewScore,
  type PaidReviews,
  type PaidReview,
  type ReviewSummary,
} from "./shared";
