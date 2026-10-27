import { useReviewNestedEvidence } from "./use-activity-evidence.js";
import type { SafeTransferActivityReference } from "@safu/core/safe-transfer-activity";
import {
  VisibleQueueRefresh,
  watchVisibleActivity,
  acceptsActivityState,
} from "./visible-queue-refresh.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
import { QueueTokenTargets } from "./queue-token-metadata.js";
import { Icon } from "./Icon.js";
import { currentTheme, selectTheme, type Theme } from "./theme.js";
import { usePublicationWorkspace } from "./use-publication-workspace.js";
import { useReviewFeedbackScroll } from "./use-review-feedback-scroll.js";
import { useAccountNavigation } from "./account-navigation.js";
import {
  buildRoute,
  historyRoute,
  parseRoute,
  incomingRoute,
  safeRoute,
  type AccountSection,
  type AccountRoute,
  type AppRoute,
  type ParsedRoute,
  type TransactionKind,
} from "./account-routes.js";
import type { HistoryFilter } from "./history-filter.js";
import type { EncodedContractCall } from "@safu/core/contract-call";
import { requiresNativeBatchRuntime } from "@safu/core/native-batch";
import { BatchComposer } from "./components/BatchComposer.js";
import { SafeBuilderProvenance } from "./components/SafeBuilderImporter.js";
import {
  reviewSafeBuilderImport,
  type ImportedBuilderSource,
  type BuilderSourceEvidence,
} from "./safe-builder-import.js";
import { initialBatchDraft, reviewBatchDraft, type BatchDraft } from "./batch-draft.js";
import type { BatchAction } from "@safu/core/batch";
import { ContractInteraction } from "./components/ContractInteraction.js";
import { emptyContractDraft, type ContractDraft } from "./contract-draft.js";
import {
  analyzeTransaction,
  assertSafeGovernanceBasis,
  createSafeGovernancePlan,
  createSafeCancellationProposal,
  parseProposal,
  isSafeCancellationProposal,
  isAdministrativeIntentKind,
  createTokenTransferProposal,
  proposalNonceRelation,
  type SafeTokenSnapshot,
  type ContractAbiEvidence,
  browserExecutionPolicyReason,
  readSafeExecutionOutcome,
  type ConfiguredChains,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
  type SafeProposal,
  type SafeStateSnapshot,
  type SafeBalanceSnapshot,
  SafeGovernanceBasisError,
  type SafeGovernanceChange,
  type SafeGovernancePlan,
} from "@safu/core";
import {
  decodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  zeroAddress,
  type Address,
  type EIP1193Provider,
} from "viem";
import { api, AppError, MAX_JSON_BYTES } from "./api.js";
import { callProposal, downloadJson, safeAddress, type CallDraft } from "./proposals.js";
import { verifyProposalApprovalHandoff } from "./proposal-approval-handoff.js";
import {
  assertSendAgainCall,
  classifySendAgain,
  prepareSendAgain,
  type SendAgainPrefill,
} from "./send-again.js";
import { signOwnerProposal, walletIdentity, walletMessage, type WalletIdentity } from "./wallet.js";

import {
  SAVED_SAFES_KEY,
  loadSavedSafes,
  updateSavedSafes,
  mergeImportedSafes,
  upsertSavedSafe,
  renameSavedSafe,
  removeSavedSafe,
  type SavedSafe,
  type SavedSafeInput,
} from "./saved-safes.js";
import { TransactionFields, selectExactValue } from "./components/TransactionFields.js";
import { TransactionIntentActions } from "./components/TransactionIntentActions.js";
import { DraftSimulation } from "./components/DraftSimulation.js";
import { TransactionExplanation } from "./components/TransactionExplanation.js";
import "./components/ReviewWorkspace.css";
import "./components/OverviewWorkspace.css";
import { CrossSafeInbox } from "./components/CrossSafeInbox.js";
import { OverviewPending } from "./components/OverviewPending.js";
import type { PendingPreviewFailure } from "./pending-preview-summary.js";
import { ChainLogo } from "./components/AssetLogo.js";
import { AccountIcon } from "./components/AccountIcon.js";
import { LoadingPlaceholder } from "./components/LoadingPlaceholder.js";
import { assetBalanceLabel } from "./asset-format.js";
import { ImportSafes } from "./components/ImportSafes.js";
import { ApprovalCollection } from "./components/ApprovalCollection.js";
import { RecoveryEvidence } from "./components/RecoveryEvidence.js";
import { SafeActivity, type ActivityReviewFeedback } from "./components/SafeActivity.js";
import { NewTransactionDialog, type TransactionAction } from "./components/NewTransactionDialog.js";
import { ReceiveDialog } from "./components/ReceiveDialog.js";
import { refreshActivityInput } from "./activity-input.js";
import { recoverRetainedTransaction, type RetainedTransaction } from "./retained-import-client.js";
import {
  observedTokenTransferAmount,
  summarizeTransactionAnalysis,
} from "./transaction-summary.js";
import { ActivityStorageRepair } from "./components/ActivityStorageRepair.js";
import {
  type SafeImportPage,
  type SafeImportQuery,
  type SafeImportRow,
} from "@safu/core/safe-import";
import {
  SAFE_ACTIVITY_KEY,
  ActivityStorageError,
  captureSafeActivityFence,
  captureSafeActivityWindow,
  checkSafeActivityWindow,
  checkSafeActivityFence,
  admitSafeActivityScope,
  enableSafeActivityAutomation,
  safeActivityScopeState,
  type ActivityFence,
  resetUnreadableSafeActivity,
  activityScope,
  activityPages,
  pendingActivityWindow,
  matchesRetainedActivityPages,
  activityRefreshFence,
  loadSafeActivity,
  safeActivityRows,
  isActivePending,
  activityPage,
  saveSafeActivityPage,
  removeSafeActivity,
  readSafeActivityPages,
  type SafeActivityAccount,
} from "./safe-activity.js";
import {
  ActivityAutomation,
  automaticContinuationQuery,
  type ActivityAutomationTask,
} from "./activity-automation.js";
import { recoverTransactionInput, type TransactionInputRecovery } from "./transaction-input.js";
import { ExecutionActions, type ExecutionActionsProps } from "./components/ExecutionActions.js";
import {
  SubmissionStatus,
  type SubmissionStatusProps,
  restoredSubmissionMessage,
  missingSubmissionPlanMessage,
} from "./components/SubmissionStatus.js";
import { TransactionTimeline } from "./components/TransactionTimeline.js";
import type { TimelineSource } from "./transaction-timeline.js";
import {
  prepareBrowserExecution,
  submitBrowserExecution,
  WalletSubmissionError,
  type BrowserExecutionPlan,
} from "./execution.js";
import { loadSubmission, saveSubmission, type SubmissionRecord } from "./submission.js";
import {
  createExecutionPreparationAutomation,
  createSubmissionMonitor,
  type SubmissionOutcome,
  type SubmissionMonitorState,
} from "./execution-automation.js";
import {
  discoverWallets,
  listenToWallet,
  preservesImportOwner,
  type InstalledWallet,
  type WalletDiscovery,
  type WalletDiscoverySnapshot,
  type WalletChangeEvent,
} from "./wallet-providers.js";
import { WalletChooser } from "./components/WalletChooser.js";
import { SafePicker } from "./components/SafePicker.js";
import { Contacts, type ContactsSession } from "./components/Contacts.js";
import { contactSchema, loadContacts, type Contact } from "./contacts.js";
import { ContactPickerButton } from "./components/ContactPicker.js";
import { ReviewExitDialog } from "./components/ReviewExitDialog.js";
import { NativeBatchReview, NativeBatchProof } from "./components/NativeBatch.js";
import { SafeGovernance, SafeGovernanceReview } from "./components/SafeGovernance.js";
import { SettingsExtensions } from "./components/SettingsExtensions.js";
import { BrowserDataTransfer } from "./components/BrowserDataTransfer.js";
import {
  TrackedTokens,
  TokenTransferReview,
  useTrackedTokenPreferences,
  type TokenReadCache,
} from "./components/TrackedTokens.js";

const governancePolicyChangedMessage =
  "Owner policy changed; return to Settings and prepare this request again.";
const ownerWalletConnectedMessage =
  "Owner wallet connected. Signing will recheck the account state.";
const reviewedTransactionMessage =
  "Transaction checked against the Safe. Review all fields before approval.";

type View =
  | "home"
  | "manage"
  | "add"
  | "overview"
  | "send"
  | "batch"
  | "contract"
  | "review"
  | "import"
  | "discover";
const accountSections = [
  { id: "overview", label: "Overview", icon: "grid" },
  { id: "assets", label: "Assets", icon: "wallet" },
  { id: "transactions", label: "Transactions", icon: "transactions" },
  { id: "contacts", label: "Contacts", icon: "contacts" },
  { id: "settings", label: "Settings", icon: "settings" },
] as const;
type ImportOrigin =
  | { view: "home" }
  | { view: "overview"; chainId: number; safe: SafeStateSnapshot["safe"]; name: string };
type ReviewExitIntent =
  | { kind: "back"; destination: View }
  | { kind: "account"; section: AccountSection }
  | { kind: "new-transaction" }
  | { kind: "route"; route: ParsedRoute }
  | { kind: "home" }
  | { kind: "add" }
  | { kind: "manage" };
interface ImportedActivityReview extends TimelineSource {
  retrievedAt: string;
  retainedAt: string;
  sourceRefresh: Awaited<ReturnType<typeof refreshActivityInput>>["sourceRefresh"];
  invalidApprovals: number;
  unsupportedApprovals: number;
  signatures: OwnerSignature[];
}
interface RetainedLookup {
  key: string;
  scope: Pick<SafeImportQuery, "chainId" | "safe">;
  wasSaved: boolean;
  status: "loading" | "ready" | "unavailable" | "blocked";
  evidence?: RetainedTransaction | undefined;
  fence?: ActivityFence;
}
interface AccountDisplayScope {
  chainId: number;
  safe: Address;
}
type Pending = "safe" | "file" | "inspection" | "wallet" | "signature";
const initialDraft: CallDraft = { to: "", amount: "", data: "0x" };
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
const actionLabels: Record<Pending, string> = {
  file: "Reading transaction file…",
  safe: "Reading the Safe…",
  inspection: "Checking the transaction…",
  wallet: "Connecting your wallet…",
  signature: "Checking account state and waiting for your wallet…",
};
interface TrackedSubmission {
  record: SubmissionRecord;
  plan?: BrowserExecutionPlan;
  status: SubmissionStatusProps["status"];
  blockNumber?: string | undefined;
  message?: string;
}

interface ConnectionFocus {
  trigger: HTMLButtonElement;
  provider: EIP1193Provider;
  scope: number;
  view: View;
  claimed: boolean;
  release(): void;
}

function AccountLoadingWorkspace({ loading }: { loading: boolean }) {
  return (
    <div
      className="overview-workspace"
      data-testid="account-loading-workspace"
      aria-busy={loading}
      aria-label={loading ? "Loading selected Safe account" : "Selected Safe account unavailable"}
    >
      <div className="overview-portfolio">
        <span className="eyebrow">ESTIMATED VALUE</span>
        <div className="overview-portfolio-value" aria-hidden="true">
          {loading ? <LoadingPlaceholder label="Loading portfolio" shape="value" /> : "—"}
        </div>
        <p className="overview-portfolio-note">
          {loading ? <LoadingPlaceholder label="Loading account" shape="line" /> : "Unavailable"}
        </p>
        <div className="overview-portfolio-actions">
          <button className="button button-dark" type="button" disabled>
            <Icon name="arrowUpRight" size={16} /> Send
          </button>
          <button className="button button-light" type="button" disabled>
            <Icon name="arrowDown" size={16} /> Receive
          </button>
          <span className="overview-native-balance">
            {loading ? (
              <LoadingPlaceholder label="Loading native balance" shape="compact" />
            ) : (
              "Unavailable"
            )}
          </span>
        </div>
      </div>
      <aside className="overview-pending" aria-labelledby="loading-transactions-heading">
        <div className="overview-section-heading">
          <h2 id="loading-transactions-heading">
            Transactions{" "}
            <span className="badge badge-numeric">
              {loading ? (
                <LoadingPlaceholder label="Loading transaction count" shape="compact" />
              ) : (
                "—"
              )}
            </span>
          </h2>
        </div>
        <div className="overview-pending-empty empty-state">
          <strong>
            {loading ? (
              <LoadingPlaceholder label="Loading transactions" shape="line" />
            ) : (
              "Unavailable"
            )}
          </strong>
          <p>
            {loading ? (
              <LoadingPlaceholder label="Loading transaction summary" shape="line" />
            ) : (
              "—"
            )}
          </p>
        </div>
      </aside>
      <section className="overview-holdings" aria-labelledby="loading-assets-heading">
        <div className="tracked-token-heading">
          <h2 id="loading-assets-heading">Top assets</h2>
        </div>
        <p className="overview-portfolio-note">
          {loading ? <LoadingPlaceholder label="Loading assets" shape="line" /> : "Unavailable"}
        </p>
      </section>
    </div>
  );
}

export function App() {
  const [theme, setTheme] = useState<Theme>(() => currentTheme());
  const trackedTokenPreferences = useTrackedTokenPreferences();
  const [chains, setChains] = useState<ConfiguredChains["chains"]>([]);
  const [chainsLoading, setChainsLoading] = useState(true);
  const [chainsError, setChainsError] = useState<string>();
  const [chainId, setChainId] = useState("");
  const [address, setAddress] = useState("");
  const [safe, setSafe] = useState<SafeStateSnapshot>();
  const safeDisplayRef = useRef(safe);
  safeDisplayRef.current = safe;
  const [accountDisplayScope, setAccountDisplayScope] = useState<AccountDisplayScope | undefined>(
    () => {
      const route = parseRoute(`${location.pathname}${location.search}${location.hash}`);
      return route.kind === "account" || route.kind === "compose"
        ? { chainId: route.chainId, safe: route.safe }
        : undefined;
    },
  );
  const tokenReadCache = useMemo<TokenReadCache>(
    () => ({ results: {} }),
    [safe?.chainId, safe?.safe],
  );
  const [queueMetadataBlocked, setQueueMetadataBlocked] = useState<string>();
  const [tokenResults, setTokenResults] = useState<TokenReadCache["results"]>({});
  const [draft, setDraft] = useState<CallDraft>(initialDraft);
  const [sendError, setSendError] = useState<string>();
  const [batchDraft, setBatchDraft] = useState<BatchDraft>(initialBatchDraft);
  const [batchImportInitiallyOpen, setBatchImportInitiallyOpen] = useState(false);
  const batchDraftRef = useRef(batchDraft);
  const [batchDraftScope, setBatchDraftScope] = useState<string>();
  const activeBatchScope = useRef<string | undefined>(undefined);
  activeBatchScope.current = safe ? `${safe.chainId}:${safe.safe}` : undefined;
  const [nativeBatchError, setNativeBatchError] = useState<string>();
  const [nativeBatchReview, setNativeBatchReview] = useState<{
    hash: string;
    actions: BatchAction[];
    tokens: (SafeTokenSnapshot | undefined)[];
    contractCalls: (EncodedContractCall | undefined)[];
    total: string;
  }>();
  const [builderReview, setBuilderReview] = useState<{
    hash: string;
    source: BuilderSourceEvidence;
  }>();
  useEffect(() => {
    const next = initialBatchDraft();
    batchDraftRef.current = next;
    setBatchDraft(next);
    setBatchDraftScope(safe ? `${safe.chainId}:${safe.safe}` : undefined);
  }, [safe?.chainId, safe?.safe]);
  const [sendToken, setSendToken] = useState<SafeTokenSnapshot>();
  const [sendAgainPrefill, setSendAgainPrefill] = useState<{
    prefill: SendAgainPrefill;
    generation: string;
    epoch: string;
    page: Pick<SafeImportPage, "kind" | "offset" | "retrievedAt">;
    source: string;
  }>();
  const [sendOrigin, setSendOrigin] = useState<AccountRoute>();
  const [contactSend, setContactSend] = useState<{ contact: Contact; safe: string }>();
  const [contactsReturn, setContactsReturn] = useState<{
    scope: string;
    session: ContactsSession;
  }>();
  const consumeContactsReturn = useCallback(() => setContactsReturn(undefined), []);
  const [tokenReview, setTokenReview] = useState<{
    hash: string;
    snapshot: SafeTokenSnapshot;
    recipient: string;
    baseUnits: string;
  }>();
  const [contractDraft, setContractDraft] = useState<ContractDraft>(emptyContractDraft);
  const [contractError, setContractError] = useState<string>();
  const [contractReview, setContractReview] = useState<{
    hash: string;
    chainId: number;
    target: string;
    data: string;
    evidence: ContractAbiEvidence;
  }>();
  useEffect(() => setContractDraft(emptyContractDraft()), [safe?.chainId, safe?.safe]);
  const [proposal, setProposal] = useState<SafeProposal>();
  const [inspection, setInspection] = useState<ProposalInspectionSnapshot>();
  const [governanceReview, setGovernanceReview] = useState<{
    plan: SafeGovernancePlan;
    invalid: boolean;
  }>();
  const [wallet, setWallet] = useState<WalletIdentity>();
  const [walletDiscovery, setWalletDiscovery] = useState<WalletDiscoverySnapshot>({ wallets: [] });
  const discovery = useRef<WalletDiscovery | undefined>(undefined);
  const [selectedWallet, setSelectedWallet] = useState<InstalledWallet>();
  const selectedWalletRef = useRef<InstalledWallet | undefined>(undefined);
  const [walletChoice, setWalletChoice] = useState<"safe" | "import">();
  const walletChoiceTrigger = useRef<HTMLButtonElement | undefined>(undefined);
  const connectionFocus = useRef<ConnectionFocus | undefined>(undefined);
  const [importOwner, setImportOwner] = useState<WalletIdentity>();
  const [signature, setSignature] = useState<OwnerSignature>();
  const [collectingApprovals, setCollectingApprovals] = useState(false);
  const [downloadedApprovals, setDownloadedApprovals] = useState<{
    hash: string;
    records: string[];
  }>();
  const [safePickerOpen, setSafePickerOpen] = useState(false);
  const [safePickerPendingId, setSafePickerPendingId] = useState<string>();
  const [safePickerWarning, setSafePickerWarning] = useState<string>();
  const [reviewExit, setReviewExit] = useState<{
    hash: string;
    revision: number;
    intent: ReviewExitIntent;
  }>();
  const [peerCollection, setPeerCollection] = useState<{
    hash: string;
    entries: OwnerSignature[];
  }>();
  const [recoveredEvidence, setRecoveredEvidence] = useState<{
    hash: string;
    recovery: TransactionInputRecovery;
  }>();
  const [ownerDisclosure, setOwnerDisclosure] = useState<{ hash: string; open: boolean }>();
  const [executionPlan, setExecutionPlan] = useState<BrowserExecutionPlan>();
  const [executionPhase, setExecutionPhase] = useState<ExecutionActionsProps["phase"]>("idle");
  const [executionError, setExecutionError] = useState<string>();
  const [restoredSubmission] = useState(() => loadSubmission());
  const [submissionWarning, setSubmissionWarning] = useState(restoredSubmission.warning);
  const [submission, setSubmission] = useState<TrackedSubmission | undefined>(() =>
    restoredSubmission.record
      ? {
          record: restoredSubmission.record,
          status: "unverified",
          message: restoredSubmissionMessage,
        }
      : undefined,
  );
  const submissionRef = useRef(submission);
  submissionRef.current = submission;
  const [checkingSubmission, setCheckingSubmission] = useState(false);
  const outcomeController = useRef<AbortController | undefined>(undefined);
  const outcomeRevision = useRef(0);
  const [view, setView] = useState<View>("home");
  const [accountSection, setAccountSection] = useState<AccountSection>("overview");
  useEffect(() => {
    if (contactsReturn && (!safe || contactsReturn.scope !== activityScope(safe)))
      setContactsReturn(undefined);
  }, [contactsReturn, safe]);
  const [transactionKind, setTransactionKind] = useState<TransactionKind>("pending");
  const [transactionHash, setTransactionHash] = useState<SafeProposal["safeTxHash"]>();
  const [incomingReference, setIncomingReference] = useState<SafeTransferActivityReference>();
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>();
  const [approvalOwner, setApprovalOwner] = useState<SafeStateSnapshot["safe"]>();
  const [routeInvalid, setRouteInvalid] = useState(false);
  const routeStarted = useRef(false);
  const [newTransactionOpen, setNewTransactionOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [proposalSource, setProposalSource] = useState<
    "compose" | "contract" | "batch" | "import" | "activity" | "settings" | "cancellation"
  >("compose");
  const [savedSafes, setSavedSafes] = useState<SavedSafe[]>([]);
  const [homeSafeQuery, setHomeSafeQuery] = useState("");
  const [homeSafeSearchOpen, setHomeSafeSearchOpen] = useState(false);
  const homeSafeSearch = useRef<HTMLInputElement>(null);
  const homeSafeSearchControl = useRef<HTMLButtonElement>(null);
  const homeSafeHeading = useRef<HTMLHeadingElement>(null);
  const [storageWarning, setStorageWarning] = useState<string>();
  const [restoredActivity] = useState(() => loadSafeActivity());
  const [activityAccounts, setActivityAccounts] = useState(restoredActivity.accounts);
  const activityAccountsRef = useRef(restoredActivity.accounts);
  const [activityWarning, setActivityWarning] = useState(restoredActivity.warning);
  const [activityUnreadable, setActivityUnreadable] = useState(restoredActivity.unreadable);
  const activityGenerationRef = useRef(restoredActivity.generation);
  const activityCleanup = useRef<AbortController | undefined>(undefined);
  const [activityRetention, setActivityRetention] = useState<{
    pages: readonly SafeImportPage[];
    needsDownload: boolean;
    downloadOnly: boolean;
  }>();
  const activityRetentionRef = useRef(activityRetention);
  const activityTransientPages = activityRetention?.downloadOnly
    ? undefined
    : activityRetention?.pages;
  const activityTransient = activityTransientPages?.[0];
  const activityRecoveryPages = activityRetention?.pages;
  const activityRecoveryPage = activityRecoveryPages?.[0];
  const activityProtected = activityRetention?.needsDownload === true;
  const rememberActivityRetention = useCallback(
    (pages: readonly SafeImportPage[] | undefined, needsDownload = false, downloadOnly = false) => {
      const retained = pages?.length ? { pages, needsDownload, downloadOnly } : undefined;
      activityRetentionRef.current = retained;
      setActivityRetention(retained);
    },
    [],
  );
  const fenceActivityRetention = useCallback(() => {
    const retained = activityRetentionRef.current;
    if (retained?.needsDownload) rememberActivityRetention(retained.pages, true, true);
    else rememberActivityRetention(undefined);
  }, [rememberActivityRetention]);
  const [activityBusy, setActivityBusy] = useState(false);
  const [activityMessage, setActivityMessage] = useState<string>();
  const [activityQueue, setActivityQueue] = useState<SafeImportQuery[]>([]);
  const activityQueueRef = useRef<SafeImportQuery[]>([]);
  const activityControl = useRef<AbortController | undefined>(undefined);
  const activityPreflight = useRef<AbortController | undefined>(undefined);
  const activityRevision = useRef(0);
  const activityStopReason = useRef<"pause" | "cancel" | undefined>(undefined);
  const activityAutomation = useMemo(() => new ActivityAutomation(), []);
  const visibleQueueRefresh = useMemo(() => new VisibleQueueRefresh(), []);
  const [pendingPreviewFailure, setPendingPreviewFailure] = useState<PendingPreviewFailure>();
  const visibleQueueControl = useRef<AbortController | undefined>(undefined);
  const [activityRefreshNote, setActivityRefreshNote] = useState<{ scope: string; text: string }>();
  const [activityRefreshCheck, setActivityRefreshCheck] = useState<{
    kind: SafeImportQuery["kind"];
    at: number;
  }>();
  const activityOpening = useRef<{ scope: string; token: number; retained?: boolean } | undefined>(
    undefined,
  );
  const [activityReviewFeedback, setActivityReviewFeedback] = useState<ActivityReviewFeedback>();
  const [activityReview, setActivityReview] = useState<ImportedActivityReview>();
  const [retainedReview, setRetainedReview] = useState<{
    evidence: RetainedTransaction;
    invalidApprovals: number;
    unsupportedApprovals: number;
  }>();
  const [retainedLookup, setRetainedLookup] = useState<RetainedLookup>();
  const retainedLookupRef = useRef<RetainedLookup | undefined>(undefined);
  const retainedControl = useRef<AbortController | undefined>(undefined);
  const rememberRetainedLookup = useCallback((value: RetainedLookup) => {
    retainedLookupRef.current = value;
    setRetainedLookup(value);
  }, []);
  const [cancellationReview, setCancellationReview] = useState<{
    hash: SafeProposal["safeTxHash"];
    target: SafeProposal;
  }>();
  const [activeId, setActiveId] = useState<string>();
  const [safeName, setSafeName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [editingSavedId, setEditingSavedId] = useState<string>();
  const [savedNameDraft, setSavedNameDraft] = useState("");
  const [savedNameError, setSavedNameError] = useState<string>();
  const [balanceObservation, setBalanceObservation] = useState<{
    scope?: string;
    revision?: number;
    snapshot?: SafeBalanceSnapshot;
    status: "loading" | "refreshing" | "ready" | "unavailable";
  }>({ status: "loading" });
  const balanceScope = safe ? activityScope(safe) : undefined;
  const balance =
    balanceScope !== undefined && balanceObservation.scope === balanceScope
      ? balanceObservation.snapshot
      : undefined;
  const [balanceRevision, setBalanceRevision] = useState(0);
  const [staleSafeSnapshot, setStaleSafeSnapshot] = useState<SafeStateSnapshot>();
  const balanceState =
    balanceScope !== undefined && balanceObservation.scope === balanceScope
      ? balanceObservation.revision === balanceRevision
        ? balanceObservation.status
        : balanceObservation.snapshot
          ? "refreshing"
          : "loading"
      : "loading";
  const [foreground, setForeground] = useState(() => document.visibilityState !== "hidden");
  const assetsObservedAt = useRef(performance.now());
  const assetRefreshContext = useRef({
    view,
    scope: safe ? activityScope(safe) : undefined,
  });
  assetRefreshContext.current = { view, scope: safe ? activityScope(safe) : undefined };
  const automaticPreparationActive = useRef(false);
  const [monitorState, setMonitorState] = useState<SubmissionMonitorState>("idle");
  const executionAutomationCallbacks = useRef<
    | {
        prepare(signal: AbortSignal, isCurrent: () => boolean): Promise<void>;
        check(
          key: string,
          signal: AbortSignal,
          isCurrent: () => boolean,
        ): Promise<SubmissionOutcome>;
        verified(key: string): void;
      }
    | undefined
  >(undefined);
  const preparationAutomation = useMemo(
    () =>
      createExecutionPreparationAutomation({
        prepare: async (signal, isCurrent) => {
          const callback = executionAutomationCallbacks.current;
          if (!callback) throw new AppError("Execution context is unavailable.");
          await callback.prepare(signal, isCurrent);
        },
        onFailure: () => {
          setExecutionPhase("idle");
          setExecutionError(
            "Execution could not be checked automatically. Use Check again to retry. Nothing was submitted.",
          );
        },
      }),
    [],
  );
  const submissionMonitor = useMemo(
    () =>
      createSubmissionMonitor({
        check: async (key, signal, isCurrent) => {
          const callback = executionAutomationCallbacks.current;
          if (!callback) throw new AppError("Submission context is unavailable.");
          return callback.check(key, signal, isCurrent);
        },
        onVerified: (key) => executionAutomationCallbacks.current?.verified(key),
        onState: setMonitorState,
      }),
    [],
  );
  useEffect(() => {
    const change = () => {
      const visible = document.visibilityState !== "hidden";
      const context = assetRefreshContext.current;
      // Choose the current asset revision before visibility enables child read effects.
      // A later passive update would first start, then cancel, the old revision's reads.
      if (
        visible &&
        context.view === "overview" &&
        context.scope !== undefined &&
        performance.now() - assetsObservedAt.current >= 60_000
      ) {
        assetsObservedAt.current = performance.now();
        setBalanceRevision((value) => value + 1);
      }
      if (!visible) {
        retainedControl.current?.abort();
        preparationAutomation.pause();
        submissionMonitor.pause();
      }
      setForeground(visible);
    };
    document.addEventListener("visibilitychange", change);
    return () => {
      document.removeEventListener("visibilitychange", change);
      preparationAutomation.destroy();
      submissionMonitor.destroy();
    };
  }, [preparationAutomation, submissionMonitor]);
  const [importText, setImportText] = useState("");
  const [handoffProposalRecovery, setHandoffProposalRecovery] = useState<{
    proposal: SafeProposal;
    input: string;
    revision: number;
  }>();
  const [importOrigin, setImportOrigin] = useState<ImportOrigin>({ view: "home" });
  const [pending, setPending] = useState<Pending>();
  const [walletBusy, setWalletBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [feedback, setFeedback] = useState<string>();
  const [copyNotice, setCopyNotice] = useState<string>();
  const copyRevision = useRef(0);
  useEffect(() => {
    if (!copyNotice) return;
    const timer = setTimeout(() => setCopyNotice(undefined), 3000);
    return () => clearTimeout(timer);
  }, [copyNotice]);
  const revision = useRef(0);
  const scopeRevision = useRef(0);
  const handoffRecoveryFocus = useRef<
    { revision: number; previousFocus: Element | null } | undefined
  >(undefined);
  const controller = useRef<AbortController | undefined>(undefined);
  const walletRequestOpen = useRef(false);
  const walletContext = useRef({ view, importOwner, wallet, pending });
  walletContext.current = { view, importOwner, wallet, pending };
  const rememberImportOwner = useCallback((identity: WalletIdentity | undefined) => {
    walletContext.current.importOwner = identity;
    setImportOwner(identity);
  }, []);
  const sessionBookmarks = useRef(false);
  const protectedBookmarks = useRef(false);
  const provider = selectedWallet?.provider;
  const displayWallet =
    walletDiscovery.wallets.find((entry) => entry.provider === provider) ?? selectedWallet;
  const walletChoiceBlocked =
    collectingApprovals ||
    pending === "safe" ||
    pending === "file" ||
    pending === "inspection" ||
    (!safe && chainsLoading);
  const mainElement = useRef<HTMLElement | null>(null);
  const transactionDataElement = useRef<HTMLDetailsElement | null>(null);
  const focusedView = useRef<string | undefined>(undefined);
  const batchImportFocus = useRef(false);
  const sendReviewButton = useReviewFeedbackScroll(sendError);
  const managedNameInput = useRef<HTMLInputElement | null>(null);
  const previousSavedEdit = useRef<string | undefined>(undefined);

  useEffect(() => {
    setDownloadedApprovals((previous) => {
      if (!previous || previous.hash !== proposal?.safeTxHash) return undefined;
      const retained = [
        ...(signature ? [signature] : []),
        ...(peerCollection?.hash === proposal.safeTxHash ? peerCollection.entries : []),
      ];
      const identities = new Set(retained.map((entry) => `${entry.owner}:${entry.signature}`));
      const records = previous.records.filter((identity) => identities.has(identity));
      return records.length === previous.records.length
        ? previous
        : { hash: previous.hash, records };
    });
  }, [proposal?.safeTxHash, signature, peerCollection]);

  useEffect(() => {
    if (
      safePickerOpen &&
      safePickerPendingId &&
      !savedSafes.some((saved) => saved.id === safePickerPendingId)
    ) {
      setSafePickerPendingId(undefined);
      setSafePickerWarning("That Safe was removed from this browser. Choose another account.");
    }
  }, [safePickerOpen, safePickerPendingId, savedSafes]);

  useEffect(() => {
    if (editingSavedId) {
      managedNameInput.current?.focus();
      managedNameInput.current?.select();
    } else if (previousSavedEdit.current) {
      mainElement.current
        ?.querySelector<HTMLElement>(
          `[data-safe-id="${CSS.escape(previousSavedEdit.current)}"] [data-testid="managed-safe-actions"] > summary`,
        )
        ?.focus();
    }
    previousSavedEdit.current = editingSavedId;
  }, [editingSavedId]);

  useEffect(() => {
    const next = `${view}:${activeId ?? ""}`;
    const previous = focusedView.current;
    focusedView.current = next;
    if (view === "batch" && !newTransactionOpen && batchImportFocus.current) {
      batchImportFocus.current = false;
      const file = mainElement.current?.querySelector<HTMLInputElement>(
        '[data-testid="batch-builder-file"]',
      );
      const tools = file?.closest("details");
      if (tools) tools.open = true;
      file?.focus();
      return;
    }
    // Contacts restores its own trigger before paint when returning from Send.
    if (
      view === "overview" &&
      accountSection === "contacts" &&
      safe &&
      contactsReturn?.scope === activityScope(safe)
    )
      return;
    if (previous !== undefined && previous !== next)
      mainElement.current?.querySelector("h1")?.focus();
  }, [view, activeId, newTransactionOpen, accountSection, safe, contactsReturn]);

  useEffect(() => {
    const intent = handoffRecoveryFocus.current;
    if (!intent) return;
    if (intent.revision !== revision.current || view !== "import") {
      handoffRecoveryFocus.current = undefined;
      return;
    }
    if (pending !== "inspection") return;
    handoffRecoveryFocus.current = undefined;
    const cancel = mainElement.current?.querySelector<HTMLButtonElement>(
      '[data-testid="cancel-transaction-input"]',
    );
    if (
      (document.activeElement === document.body ||
        document.activeElement === intent.previousFocus) &&
      cancel &&
      !cancel.disabled
    )
      cancel.focus();
  }, [pending, view]);

  const stopActivity = useCallback(
    (reason: "pause" | "cancel" = "cancel") => {
      if (reason === "cancel") {
        activityAutomation.cancel();
        if (activityControl.current) activityStopReason.current = "cancel";
      }
      visibleQueueControl.current?.abort();
      activityRevision.current++;
      activityPreflight.current?.abort();
      if (reason === "pause" && activityQueueRef.current.length === 0)
        setActivityMessage(undefined);
      if (activityControl.current && !activityControl.current.signal.aborted) {
        if (activityStopReason.current !== "cancel") activityStopReason.current = reason;
        activityControl.current.abort();
        setActivityMessage(
          reason === "cancel"
            ? "Transaction import stopped. Your saved Safes are unchanged."
            : undefined,
        );
      }
    },
    [activityAutomation],
  );

  useEffect(() => {
    if (!foreground) stopActivity("pause");
  }, [foreground, stopActivity]);

  const invalidate = useCallback(
    (scopeChanged = false) => {
      stopActivity("pause");
      revision.current++;
      handoffRecoveryFocus.current = undefined;
      setHandoffProposalRecovery(undefined);
      setReviewExit(undefined);
      if (scopeChanged) {
        scopeRevision.current++;
        setWalletChoice(undefined);
        setSafePickerOpen(false);
        setSafePickerPendingId(undefined);
        connectionFocus.current?.release();
        connectionFocus.current = undefined;
      }
      controller.current?.abort();
      if (scopeChanged) setSignature(undefined);
      setExecutionPlan(undefined);
      setExecutionPhase("idle");
      setExecutionError(undefined);
      setPending(undefined);
      setError(undefined);
      setNativeBatchError(undefined);
      setSendError(undefined);
      setContractError(undefined);
      setActivityReviewFeedback(undefined);
      setFeedback(undefined);
      setCopyNotice(undefined);
      return revision.current;
    },
    [stopActivity],
  );

  const blockRetainedLookup = useCallback(
    (scope?: Pick<SafeImportQuery, "chainId" | "safe">) => {
      const lookup = retainedLookupRef.current;
      if (!lookup || (scope && activityScope(scope) !== activityScope(lookup.scope))) return;
      retainedControl.current?.abort();
      rememberRetainedLookup({ ...lookup, status: "blocked", evidence: undefined });
      if (activityOpening.current?.scope === activityScope(lookup.scope)) invalidate(true);
    },
    [invalidate, rememberRetainedLookup],
  );

  function clearProposal() {
    setRetainedReview(undefined);
    setCancellationReview(undefined);
    setActivityReview(undefined);
    setRecoveredEvidence(undefined);
    setNativeBatchReview(undefined);
    setBuilderReview(undefined);
    setContractReview(undefined);
    setDownloadedApprovals(undefined);
    setTokenReview(undefined);
    setGovernanceReview(undefined);
    setProposal(undefined);
    setPeerCollection(undefined);
  }

  function requestSignal() {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    return AbortSignal.any([next.signal, AbortSignal.timeout(25_000)]);
  }

  function governanceSnapshot(
    snapshot: SafeStateSnapshot | ProposalInspectionSnapshot,
  ): SafeStateSnapshot {
    return {
      chainId: snapshot.chainId,
      safe: snapshot.safe,
      blockNumber: snapshot.blockNumber,
      version: snapshot.version,
      nonce: snapshot.nonce,
      owners: snapshot.owners,
      threshold: snapshot.threshold,
    };
  }

  function markGovernanceDrift(plan: SafeGovernancePlan) {
    setGovernanceReview((current) =>
      current?.plan.proposal.safeTxHash === plan.proposal.safeTxHash
        ? { ...current, invalid: true }
        : current,
    );
  }

  function assertGovernanceSnapshot<T extends SafeStateSnapshot>(
    plan: SafeGovernancePlan | undefined,
    snapshot: T,
  ): T {
    if (!plan) return snapshot;
    try {
      assertSafeGovernanceBasis(plan, governanceSnapshot(snapshot));
      return snapshot;
    } catch (failure) {
      if (failure instanceof SafeGovernanceBasisError) {
        markGovernanceDrift(plan);
        throw new AppError(governancePolicyChangedMessage);
      }
      throw failure;
    }
  }

  async function inspectGovernanceProposal(
    next: SafeProposal,
    signal: AbortSignal,
    plan: SafeGovernancePlan | undefined,
  ) {
    return assertGovernanceSnapshot(plan, await api.inspect(next, signal));
  }

  async function simulateGovernanceProposal(
    body: Parameters<typeof api.simulate>[0],
    signal: AbortSignal,
    plan: SafeGovernancePlan | undefined,
  ) {
    const result = await api.simulate(body, signal);
    assertGovernanceSnapshot(plan, result.state);
    return result;
  }

  useEffect(() => {
    const control = new AbortController();
    void api
      .chains(AbortSignal.any([control.signal, AbortSignal.timeout(25_000)]))
      .then((result) => {
        if (control.signal.aborted) return;
        setChains(result.chains);
        setChainId(String(result.chains[0]?.chainId ?? ""));
        setChainsLoading(false);
      })
      .catch((failure: unknown) => {
        if (control.signal.aborted) return;
        setChainsError(
          failure instanceof AppError
            ? failure.message
            : "Could not load networks. Refresh and try again.",
        );
        setChainsLoading(false);
      });
    return () => {
      control.abort();
      connectionFocus.current?.release();
      connectionFocus.current = undefined;
      controller.current?.abort();
      outcomeController.current?.abort();
      activityControl.current?.abort();
      visibleQueueControl.current?.abort();
      activityPreflight.current?.abort();
      activityCleanup.current?.abort();
      retainedControl.current?.abort();
      activityRevision.current++;
      outcomeRevision.current++;
      revision.current++;
      scopeRevision.current++;
    };
  }, []);

  useEffect(() => {
    const saved = loadSavedSafes();
    setSavedSafes(saved.safes);
    setStorageWarning(saved.warning);
    const changed = (event: StorageEvent) => {
      if (event.key !== SAVED_SAFES_KEY && event.key !== null) return;
      const current = loadSavedSafes();
      if (current.warning) setStorageWarning(current.warning);
      else if (!sessionBookmarks.current) {
        setSavedSafes(current.safes);
        setStorageWarning(undefined);
      }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== SAFE_ACTIVITY_KEY && event.key !== SAVED_SAFES_KEY && event.key !== null)
        return;
      visibleQueueControl.current?.abort();
      const current = loadSafeActivity();
      const previousGeneration = activityGenerationRef.current;
      const lookup = retainedLookupRef.current;
      if (
        lookup &&
        (current.warning ||
          current.generation !== previousGeneration ||
          (lookup.fence &&
            safeActivityScopeState(current, lookup.scope).epoch !== lookup.fence.scopeEpoch))
      )
        blockRetainedLookup();
      setActivityUnreadable(current.unreadable);
      if (current.generation !== undefined) activityGenerationRef.current = current.generation;
      if (current.generation !== undefined && current.generation !== previousGeneration) {
        stopActivity();
        activityQueueRef.current = [];
        setActivityQueue([]);
        fenceActivityRetention();
        setActivityReviewFeedback(undefined);
        if (activityOpening.current) invalidate(true);
        setActivityMessage(
          "Imported snapshots changed in another tab. Old import work was discarded; request any new import explicitly.",
        );
      }
      if (current.warning) setActivityWarning(current.warning);
      else {
        activityAccountsRef.current = current.accounts;
        setActivityAccounts(current.accounts);
        if (!activityRetentionRef.current?.needsDownload) setActivityWarning(undefined);
      }
      const bookmarks = loadSavedSafes();
      if (bookmarks.warning) return;
      const allowed = new Set(bookmarks.safes.map(activityScope));
      if (lookup?.wasSaved && !allowed.has(activityScope(lookup.scope))) blockRetainedLookup();
      const opening = activityOpening.current;
      if (opening && !opening.retained && !allowed.has(opening.scope)) {
        invalidate(true);
        setFeedback("This Safe was removed. Its imported transaction check was stopped.");
      }
      if (activityQueueRef.current.some((query) => !allowed.has(activityScope(query))))
        stopActivity();
      const remaining = activityQueueRef.current.filter((query) =>
        allowed.has(activityScope(query)),
      );
      activityQueueRef.current = remaining;
      setActivityQueue(remaining);
      const retained = activityRetentionRef.current;
      if (retained && !retained.pages.every((page) => allowed.has(activityScope(page)))) {
        rememberActivityRetention(undefined);
        if (!current.warning) setActivityWarning(undefined);
      }
      const orphaned = activityAccountsRef.current.filter(
        (account) => !allowed.has(activityScope(account)),
      );
      activityCleanup.current?.abort();
      const cleanup = new AbortController();
      activityCleanup.current = cleanup;
      const cleanupSignal = AbortSignal.any([cleanup.signal, AbortSignal.timeout(1500)]);
      let generation = current.generation;
      if (generation !== undefined)
        void orphaned
          .reduce<Promise<void>>(async (previous, account) => {
            await previous;
            cleanupSignal.throwIfAborted();
            if (generation === undefined) throw new AppError("Snapshot context is unavailable.");
            const removed = await removeSafeActivity(activityAccountsRef.current, account, {
              generation,
              signal: cleanupSignal,
              intent: "orphan-cleanup",
            });
            if (cleanup.signal.aborted || activityGenerationRef.current !== generation) return;
            if (removed.generation !== undefined) {
              generation = removed.generation;
              activityGenerationRef.current = generation;
            }
            activityAutomation.forget(account);
            activityAccountsRef.current = removed.accounts;
            setActivityAccounts(removed.accounts);
            if (removed.warning) {
              if (activityRetentionRef.current?.needsDownload) setActivityMessage(removed.warning);
              else setActivityWarning(removed.warning);
            }
          }, Promise.resolve())
          .catch(() => {
            if (!cleanup.signal.aborted)
              setActivityMessage(
                "Snapshot cleanup could not be confirmed. Other stored data was left alone.",
              );
          });
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [
    invalidate,
    stopActivity,
    rememberActivityRetention,
    fenceActivityRetention,
    blockRetainedLookup,
  ]);

  useEffect(() => {
    if (!safe) {
      setBalanceObservation({ status: "loading" });
      return;
    }
    const scope = activityScope(safe);
    const control = new AbortController();
    setBalanceObservation((current) =>
      current.scope === scope && current.snapshot
        ? { ...current, revision: balanceRevision, status: "refreshing" }
        : { scope, revision: balanceRevision, status: "loading" },
    );
    void api
      .balance(
        safe.chainId,
        safe.safe,
        AbortSignal.any([control.signal, AbortSignal.timeout(25_000)]),
      )
      .then((result) => {
        if (control.signal.aborted) return;
        if (result.chainId !== safe.chainId || result.safe !== safe.safe) {
          setBalanceObservation({ scope, revision: balanceRevision, status: "unavailable" });
          return;
        }
        setBalanceObservation({
          scope,
          revision: balanceRevision,
          snapshot: result,
          status: "ready",
        });
      })
      .catch(() => {
        if (!control.signal.aborted)
          setBalanceObservation({ scope, revision: balanceRevision, status: "unavailable" });
      });
    return () => control.abort();
  }, [safe?.chainId, safe?.safe, balanceRevision]);

  useEffect(() => {
    const current = discoverWallets(window, () => window.ethereum, setWalletDiscovery);
    discovery.current = current;
    return () => {
      current.stop();
      discovery.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (!provider) return;
    const reset = (keepImport: boolean) => {
      const context = walletContext.current;
      // Every notification still discards pending transaction work and readiness.
      invalidate();
      setWallet(undefined);
      if (!keepImport) rememberImportOwner(undefined);
      if (context.view === "discover" && !keepImport)
        setFeedback("Wallet changed. Reconnect your selected wallet to find its Safes.");
      else if (context.wallet)
        setFeedback("Wallet changed. Reconnect before approving or executing a transaction.");
      else if (context.pending || walletRequestOpen.current)
        setFeedback(
          "Wallet changed. Try the current action again after any open wallet request finishes.",
        );
    };
    const changed = (event: WalletChangeEvent, payload: unknown) => {
      // The old provider may emit before React detaches its listeners after selection.
      if (selectedWalletRef.current?.provider !== provider) return;
      const current = walletContext.current.importOwner;
      reset(current !== undefined && preservesImportOwner(event, payload, current.account));
    };
    const disconnected = () => {
      if (selectedWalletRef.current?.provider !== provider) return;
      scopeRevision.current++;
      reset(false);
    };
    return listenToWallet(provider, changed, disconnected, () => {
      disconnected();
      setError(
        "Wallet notifications failed. Reconnect to recheck your account. Safu will not choose a different wallet.",
      );
    });
  }, [provider, invalidate, rememberImportOwner]);

  useEffect(() => {
    const target = connectionFocus.current;
    if (!target || walletBusy) return;
    connectionFocus.current = undefined;
    target.release();
    if (
      target.scope === scopeRevision.current &&
      target.view === view &&
      selectedWalletRef.current?.provider === target.provider &&
      !target.claimed &&
      document.activeElement === document.body &&
      target.trigger.isConnected &&
      !target.trigger.disabled
    )
      target.trigger.focus();
  }, [walletBusy, view, provider]);

  function changeAccount(nextChain: string, nextAddress: string) {
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    setSendToken(undefined);
    setDraft(initialDraft);
    invalidate(true);
    setChainId(nextChain);
    setAddress(nextAddress);
    setSafe(undefined);
    clearProposal();
    setInspection(undefined);
  }
  function changeDraft(next: CallDraft) {
    if (contactSend && next.to !== contactSend.contact.address) setContactSend(undefined);
    setSendAgainPrefill(undefined);
    invalidate(true);
    setDraft(next);
    clearProposal();
    setInspection(undefined);
  }
  function changeContractDraft(next: ContractDraft) {
    invalidate(true);
    setContractDraft(next);
    clearProposal();
    setInspection(undefined);
  }
  function openInbox(route: AccountRoute) {
    if (chainsLoading || busy || walletBusy) return;
    const bookmarks = loadSavedSafes();
    const stored = loadSafeActivity();
    const saved = bookmarks.safes.some((entry) => activityScope(entry) === activityScope(route));
    const retained = stored.accounts.find(
      (account) => activityScope(account) === activityScope(route),
    );
    if (
      bookmarks.warning ||
      sessionBookmarks.current ||
      stored.warning ||
      activityProtected ||
      !saved ||
      (route.hash !== undefined &&
        !safeActivityRows(retained).some(
          ({ page, row }) => page.kind === "pending" && row.proposal.safeTxHash === route.hash,
        ))
    ) {
      setActivityMessage(
        "Saved snapshots changed or are unavailable. Open the current saved Safe instead.",
      );
      return;
    }
    if (stored.generation !== activityGenerationRef.current) {
      stopActivity();
      discardObsoleteActivity();
      return;
    }
    // A storage event may still be queued. The destination must use the exact
    // snapshot read above, including same-hash replacements and source metadata.
    rememberActivityAccounts(stored.accounts);
    setSavedSafes(bookmarks.safes);
    requestReviewExit({ kind: "route", route });
  }
  function goHome() {
    navigation.commit({ kind: "home" });
    setRouteInvalid(false);
    setSendToken(undefined);
    setDraft(initialDraft);
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    invalidate(true);
    setView("home");
    setSafe(undefined);
    setAccountDisplayScope(undefined);
    clearProposal();
    setInspection(undefined);
    setWallet(undefined);
    setActiveId(undefined);
  }
  function addSafe() {
    navigation.commit({ kind: "import" });
    setRouteInvalid(false);
    setSendToken(undefined);
    setDraft(initialDraft);
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    invalidate(true);
    setView("add");
    setSafe(undefined);
    setAccountDisplayScope(undefined);
    clearProposal();
    setInspection(undefined);
    setWallet(undefined);
    setActiveId(undefined);
    setAddress("");
    setSafeName("");
  }
  function updateSafes(operation: (current: readonly SavedSafe[]) => SavedSafe[]) {
    const result = updateSavedSafes(
      savedSafes,
      { sessionOnly: sessionBookmarks.current, readProtected: protectedBookmarks.current },
      operation,
    );
    sessionBookmarks.current = result.sessionOnly;
    protectedBookmarks.current = result.readProtected;
    setSavedSafes(result.safes);
    setStorageWarning(result.warning);
    return result.safes;
  }
  function reloadBrowserDataSafes() {
    const current = loadSavedSafes();
    if (current.warning) {
      setStorageWarning(current.warning);
      return;
    }
    sessionBookmarks.current = false;
    protectedBookmarks.current = false;
    setSavedSafes(current.safes);
    setStorageWarning(undefined);
  }
  function rememberActivityAccounts(accounts: SafeActivityAccount[]) {
    activityAccountsRef.current = accounts;
    setActivityAccounts(accounts);
  }
  const activityQueryKey = (query: SafeImportQuery) =>
    `${activityScope(query)}:${query.kind}:${query.offset}`;

  function discardObsoleteActivity() {
    const current = loadSafeActivity();
    rememberActivityAccounts(current.accounts);
    fenceActivityRetention();
    setActivityWarning(current.warning);
    setActivityUnreadable(current.unreadable);
    if (current.generation !== undefined) activityGenerationRef.current = current.generation;
    activityQueueRef.current = [];
    setActivityQueue([]);
    setActivityReviewFeedback(undefined);
    setActivityMessage(
      "Imported snapshots changed. Old import work was discarded; request a new import explicitly.",
    );
  }
  async function runActivityBatch(
    batch: SafeImportQuery[],
    automatic?: readonly ActivityAutomationTask[],
  ) {
    visibleQueueControl.current?.abort();
    if (
      activityControl.current ||
      activityRetentionRef.current?.needsDownload ||
      batch.length === 0
    )
      return;
    const control = new AbortController();
    const token = ++activityRevision.current;
    activityControl.current = control;
    activityStopReason.current = undefined;
    setActivityBusy(true);
    let completed = 0;
    let successful = false;
    let sourceSucceeded = true;
    let discardedPage: "generation" | "removed" | "scope" | undefined;
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(30_000)]);
    const fences = new Map<string, ActivityFence & { ordinaryWindow: string }>();
    let activeQuery: SafeImportQuery | undefined;
    try {
      await batch.reduce<Promise<void>>(async (previous, query) => {
        await previous;
        const key = activityQueryKey(query);
        if (fences.has(key)) return;
        const fence =
          automatic?.find((task) => activityScope(task.query) === activityScope(query))?.fence ??
          (await captureSafeActivityFence(query, { signal }));
        if (signal.aborted || token !== activityRevision.current) return;
        if (fence.generation !== activityGenerationRef.current) {
          discardObsoleteActivity();
          return;
        }
        fences.set(key, await captureSafeActivityWindow(query, fence, { signal }));
      }, Promise.resolve());
      signal.throwIfAborted();
      if (token !== activityRevision.current) return;
      await readSafeActivityPages(batch, {
        signal,
        onStart: async (query) => {
          const fence = fences.get(activityQueryKey(query));
          if (!fence) throw new AppError("Snapshot context is unavailable.");
          await checkSafeActivityWindow(query, fence, { signal });
          if (signal.aborted || token !== activityRevision.current)
            throw signal.reason ?? new AppError("Transaction import stopped.");
          const bookmarks = loadSavedSafes();
          if (bookmarks.warning) {
            control.abort();
            return;
          }
          if (!bookmarks.safes.some((entry) => activityScope(entry) === activityScope(query))) {
            const remaining = activityQueueRef.current.filter(
              (entry) => activityScope(entry) !== activityScope(query),
            );
            activityQueueRef.current = remaining;
            setActivityQueue(remaining);
            control.abort();
            return;
          }
          activityAutomation.recordAttempt(query, fence);
          activeQuery = query;
          setActivityMessage(
            `Safes saved. Importing transaction pages: ${completed + 1} of ${batch.length}…`,
          );
        },
        onPage: async (page) => {
          if (signal.aborted || token !== activityRevision.current) return false;
          const fence = fences.get(activityQueryKey(page));
          if (!fence) throw new AppError("Snapshot context is unavailable.");
          const result = await saveSafeActivityPage(activityAccountsRef.current, page, {
            ...fence,
            signal,
            initialOnly: automatic !== undefined,
          });
          // Intentional cancellation invalidates this result; an acquisition/deadline
          // failure after a page arrived must still preserve its recovery copy.
          if (control.signal.aborted || token !== activityRevision.current) return false;
          rememberActivityAccounts(result.accounts);
          setActivityUnreadable(loadSafeActivity().unreadable);
          completed += 1;
          if (result.discarded) {
            discardedPage = result.discarded;
            if (result.discarded === "generation") discardObsoleteActivity();
            const remaining =
              result.discarded === "generation"
                ? []
                : activityQueueRef.current.filter(
                    (query) => activityScope(query) !== activityScope(page),
                  );
            activityQueueRef.current = remaining;
            setActivityQueue(remaining);
            return false;
          }
          rememberActivityRetention(
            result.transientPages,
            result.warning !== undefined &&
              result.transientPages?.some(
                (snapshotValue) =>
                  snapshotValue.status === "ok" &&
                  (snapshotValue.rows.length > 0 || snapshotValue.kind === "history"),
              ) === true,
          );
          setActivityWarning(result.warning ?? api.activityImportWarning());
          if (result.warning) {
            activityAutomation.pauseScope(page, fence);
            return false;
          }
          if (page.status === "ok" || page.status === "unsupported") {
            const remaining = activityQueueRef.current.filter(
              (query) => activityQueryKey(query) !== activityQueryKey(page),
            );
            activityQueueRef.current = remaining;
            setActivityQueue(remaining);
          }
          sourceSucceeded &&= page.status === "ok" || page.status === "unsupported";
          if (!sourceSucceeded) activityAutomation.pauseScope(page, fence);
          return sourceSucceeded;
        },
      });
      successful =
        sourceSucceeded &&
        completed === batch.length &&
        discardedPage === undefined &&
        !signal.aborted &&
        !activityRetentionRef.current?.needsDownload;
      if (token === activityRevision.current)
        setActivityMessage(
          `${discardedPage === "generation" ? "Imported snapshots changed. Old import work was discarded. " : discardedPage === "removed" ? "A removed Safe's late transaction page was discarded. " : ""}${
            activityQueueRef.current.length
              ? `Safes remain saved. ${activityQueueRef.current.length} transaction categories are not imported. Continue explicitly when the source and browser storage are available.`
              : "Transaction import checks finished. Each category shows what was available."
          }`,
        );
    } catch (failure) {
      if (token === activityRevision.current) {
        const fence = activeQuery ? fences.get(activityQueryKey(activeQuery)) : undefined;
        if (activeQuery && fence && !control.signal.aborted) {
          activityAutomation.pauseScope(activeQuery, fence);
          const failedKey = activityQueryKey(activeQuery);
          if (automatic?.some((task) => activityQueryKey(task.query) === failedKey))
            activityAutomation.recordInitialFailure(activeQuery, fence);
        }
        const current = loadSafeActivity();
        setActivityUnreadable(current.unreadable);
        if (current.warning) setActivityWarning(current.warning);
        if (failure instanceof ActivityStorageError && failure.kind === "generation")
          discardObsoleteActivity();
        setActivityMessage(
          control.signal.aborted
            ? "Transaction import stopped. Your saved Safes are unchanged."
            : `Safes remain saved. ${failure instanceof AppError ? failure.message.slice(0, 160) : "Transaction pages could not be imported. Try again later."}`,
        );
      }
    } finally {
      if (automatic) {
        if (activityStopReason.current === "pause") activityAutomation.defer(automatic);
        else activityAutomation.settle(successful);
      }
      if (activityControl.current === control) {
        activityControl.current = undefined;
        setActivityBusy(false);
      }
    }
  }
  async function queueActivityPages(queries: SafeImportQuery[], automatic = false) {
    if (activityRetentionRef.current?.needsDownload) return;
    const bookmarks = loadSavedSafes();
    if (
      bookmarks.warning ||
      queries.some(
        (query) => !bookmarks.safes.some((entry) => activityScope(entry) === activityScope(query)),
      )
    ) {
      setActivityMessage("Save this Safe in browser storage before importing its transactions.");
      return;
    }
    const token = activityRevision.current;
    if (!automatic) {
      activityPreflight.current?.abort();
      const control = new AbortController();
      activityPreflight.current = control;
      const signal = AbortSignal.any([control.signal, AbortSignal.timeout(1500)]);
      try {
        await queries.reduce<Promise<void>>(async (previous, query) => {
          await previous;
          signal.throwIfAborted();
          if (token !== activityRevision.current)
            throw new AppError("Transaction import context changed.");
          if (query.offset === 0) {
            const fence = await captureSafeActivityFence(query, { signal });
            if (token !== activityRevision.current) return;
            await api.cancelActivityImport(query, signal);
            signal.throwIfAborted();
            if (token !== activityRevision.current) return;
            await enableSafeActivityAutomation(query, { ...fence, signal });
            if (token !== activityRevision.current) return;
            activityAutomation.retry(query);
          }
        }, Promise.resolve());
        signal.throwIfAborted();
      } catch (failure) {
        if (control.signal.aborted || token !== activityRevision.current) return;
        setActivityWarning(
          failure instanceof AppError
            ? failure.message
            : "Snapshot import could not be resumed. Try again.",
        );
        return;
      } finally {
        if (activityPreflight.current === control) activityPreflight.current = undefined;
      }
    }
    if (token !== activityRevision.current) return;
    const unique = new Map(
      [...queries, ...activityQueueRef.current].map((query) => [activityQueryKey(query), query]),
    );
    const next = [...unique.values()].filter((query) =>
      bookmarks.safes.some((entry) => activityScope(entry) === activityScope(query)),
    );
    activityQueueRef.current = next;
    setActivityQueue(next);
    void runActivityBatch(queries);
  }
  function startActivityImport(scopes: readonly Pick<SafeImportQuery, "chainId" | "safe">[]) {
    if (sessionBookmarks.current) return;
    try {
      activityAutomation.enqueueInitial(scopes, loadSafeActivity());
      activityQueueRef.current = activityAutomation.pending().map((task) => task.query);
      setActivityQueue(activityQueueRef.current);
    } catch (failure) {
      setActivityMessage(
        failure instanceof AppError
          ? failure.message
          : "Transaction import could not start. Saved Safes are unchanged.",
      );
    }
  }
  function continueActivityImport() {
    if (busy || walletBusy || activityRetentionRef.current?.needsDownload) return;
    const scopes = new Set<string>();
    const batch = activityQueueRef.current
      .filter((query) => {
        const scope = activityScope(query);
        if (!scopes.has(scope) && scopes.size >= 4) return false;
        scopes.add(scope);
        return true;
      })
      .slice(0, 8);
    void runActivityBatch(batch);
  }
  function activityDownloadRequested(pages: readonly SafeImportPage[]) {
    const retained = activityRetentionRef.current;
    const page = pages[0];
    if (!retained || !page || !matchesRetainedActivityPages(retained.pages, pages)) return;
    const remaining = activityQueueRef.current.filter(
      (query) => activityQueryKey(query) !== activityQueryKey(page),
    );
    rememberActivityRetention(retained.downloadOnly ? undefined : retained.pages);
    activityQueueRef.current = remaining;
    setActivityQueue(remaining);
    setActivityWarning(undefined);
    setActivityMessage(
      "Source snapshot download requested. Check the file was saved before continuing; browser snapshot storage may still be unavailable.",
    );
  }
  async function clearActivity(scope: Pick<SafeImportQuery, "chainId" | "safe">) {
    setQueueMetadataBlocked(`${activityScope(scope)}:${tokenGeneration}`);
    blockRetainedLookup(scope);
    stopActivity();
    if (activityOpening.current?.scope === activityScope(scope)) invalidate(true);
    if (activityReviewFeedback && activityScope(activityReviewFeedback) === activityScope(scope))
      setActivityReviewFeedback(undefined);
    const retained = activityRetentionRef.current;
    if (retained && retained.pages.some((page) => activityScope(page) === activityScope(scope)))
      rememberActivityRetention(undefined);
    const remaining = activityQueueRef.current.filter(
      (query) => activityScope(query) !== activityScope(scope),
    );
    activityQueueRef.current = remaining;
    setActivityQueue(remaining);
    void api
      .cancelActivityImport(scope, AbortSignal.timeout(5000))
      .catch(() =>
        setActivityMessage(
          "Local cleanup continues. Background cancellation could not be confirmed; its job expires within ten minutes.",
        ),
      );
    const generation = activityGenerationRef.current;
    if (generation === undefined) {
      const message =
        "Unreadable imported snapshots need explicit repair before persistent cleanup.";
      if (activityRetentionRef.current?.needsDownload) setActivityMessage(message);
      else setActivityWarning(message);
      return;
    }
    const fence = await captureSafeActivityFence(scope);
    const result = await removeSafeActivity(activityAccountsRef.current, scope, { ...fence });
    if (activityGenerationRef.current !== generation) return;
    if (result.discarded === "generation") {
      discardObsoleteActivity();
      return;
    }
    if (result.generation !== undefined) activityGenerationRef.current = result.generation;
    activityAutomation.forget(scope);
    rememberActivityAccounts(result.accounts);
    // Clearing another Safe must not release the only unsaved page for this tab.
    if (activityRetentionRef.current?.needsDownload) {
      if (result.warning) setActivityMessage(result.warning);
    } else setActivityWarning(result.warning);
  }
  async function resetActivity(raw: string) {
    blockRetainedLookup();
    stopActivity();
    activityCleanup.current?.abort();
    if (activityOpening.current) invalidate(true);
    const result = await resetUnreadableSafeActivity(raw);
    if (result.status === "reset") {
      void savedSafes
        .reduce<Promise<void>>(async (previous, scope) => {
          await previous;
          await api.cancelActivityImport(scope, AbortSignal.timeout(5000));
        }, Promise.resolve())
        .catch(() =>
          setActivityMessage(
            "Snapshots were reset. Background cancellation could not be confirmed; jobs expire within ten minutes.",
          ),
        );
      activityGenerationRef.current = result.generation;
      rememberActivityAccounts([]);
      rememberActivityRetention(undefined);
      activityQueueRef.current = [];
      setActivityQueue([]);
      setActivityWarning(undefined);
      setActivityUnreadable(undefined);
      setActivityReviewFeedback(undefined);
      setActivityMessage(
        "Imported snapshots were reset. Saved Safes and checked transaction files are separate; new imports require an explicit request.",
      );
    } else {
      setActivityMessage(result.message);
      // Preserve the raw confirmation/recovery copy, including unconfirmed writes.
    }
    return result;
  }
  async function openActivity(
    row: SafeImportRow,
    page: SafeImportPage,
    mode: "review" | "reject" = "review",
  ) {
    if (!safe || busy || walletBusy) return;
    if (
      page.kind !== "pending" ||
      row.source.isExecuted ||
      activityScope(page) !== activityScope(safe) ||
      activityScope(row.proposal) !== activityScope(safe)
    )
      return;
    const feedbackScope = {
      chainId: safe.chainId,
      safe: safe.safe,
      hash: row.proposal.safeTxHash,
    };
    const bookmarks = loadSavedSafes();
    if (
      bookmarks.warning ||
      !bookmarks.safes.some((entry) => activityScope(entry) === activityScope(safe))
    ) {
      setActivityReviewFeedback({
        ...feedbackScope,
        status: "error",
        message: "This Safe is no longer saved. Import it again before opening its snapshot.",
      });
      return;
    }
    const token = invalidate(true);
    const signal = requestSignal();
    const opening = { scope: activityScope(safe), token };
    activityOpening.current = opening;
    setActivityReviewFeedback({
      ...feedbackScope,
      status: "pending",
      message:
        mode === "reject"
          ? "Preparing an on-chain rejection…"
          : "Checking this proposal against the Safe…",
    });
    setPending("inspection");
    try {
      const target = parseProposal(row.proposal);
      const selectedPage = { kind: page.kind, offset: page.offset, retrievedAt: page.retrievedAt };
      const selectedRow = {
        ...row,
        proposal: target,
        source: structuredClone(row.source),
        approvalCandidates: row.approvalCandidates.map((entry) => ({ ...entry })),
      };
      const fence = await captureSafeActivityFence(safe, { signal });
      if (fence.generation !== activityGenerationRef.current) {
        discardObsoleteActivity();
        return;
      }
      const stored = loadSafeActivity();
      const retained =
        activityRetentionRef.current?.pages.includes(page) &&
        !activityRetentionRef.current?.downloadOnly;
      if (
        !retained &&
        !stored.accounts.some(
          (account) =>
            activityScope(account) === activityScope(safe) &&
            activityPages(account).some(
              (candidate) =>
                candidate.kind === selectedPage.kind &&
                candidate.offset === selectedPage.offset &&
                candidate.retrievedAt === selectedPage.retrievedAt &&
                candidate.rows.some((entry) => entry.proposal.safeTxHash === target.safeTxHash),
            ),
        )
      )
        throw new AppError(
          "This snapshot changed. Open the currently retained transaction instead.",
        );
      await checkSafeActivityFence(safe, fence, { signal });
      if (token !== revision.current || signal.aborted) return;
      // Target approvals bind another hash and are unnecessary for a new rejection.
      const recovered =
        mode === "review"
          ? await refreshActivityInput(
              selectedRow,
              selectedPage.retrievedAt,
              signal,
              api.refreshActivityTransaction,
              {
                beforeRecovery: async () => {
                  await checkSafeActivityFence(safe, fence, { signal });
                  signal.throwIfAborted();
                  if (token !== revision.current)
                    throw new AppError("The imported transaction context changed.");
                },
              },
            )
          : undefined;
      if (token !== revision.current || signal.aborted) return;
      if (!chains.some((chain) => chain.chainId === target.chainId))
        throw new AppError("This proposal's network is not configured in this app.");
      await checkSafeActivityFence(safe, fence, { signal });
      if (token !== revision.current || signal.aborted) return;
      const cancellation = mode === "reject" ? createSafeCancellationProposal(target) : undefined;
      await inspect(cancellation ?? target, {
        token,
        signal,
        activityFence: fence,
        ...(recovered
          ? {
              activity: {
                chainId: recovered.proposal.chainId,
                safe: recovered.proposal.safe,
                hash: recovered.proposal.safeTxHash,
                source: structuredClone(recovered.row.source),
                candidates: recovered.row.approvalCandidates.map((entry) => ({ ...entry })),
                retrievedAt: recovered.retrievedAt,
                retainedAt: recovered.retainedAt,
                sourceRefresh: recovered.sourceRefresh,
                signatures: recovered.signatures,
                invalidApprovals: recovered.invalidApprovals,
                unsupportedApprovals: recovered.unsupportedApprovals,
              },
            }
          : { cancellationTarget: target }),
      });
      if (token === revision.current && !signal.aborted) setActivityReviewFeedback(undefined);
    } catch (failure) {
      if (
        token === revision.current &&
        failure instanceof ActivityStorageError &&
        failure.kind === "generation"
      ) {
        discardObsoleteActivity();
      } else if (token === revision.current)
        setActivityReviewFeedback({
          ...feedbackScope,
          status: "error",
          message: signal.aborted
            ? "The imported transaction check took too long. Your snapshot is unchanged. Try Review again."
            : failure instanceof AppError
              ? failure.message
              : "This imported transaction could not be verified. Its snapshot is unchanged.",
        });
    } finally {
      if (activityOpening.current === opening) activityOpening.current = undefined;
      if (token === revision.current) setPending(undefined);
    }
  }

  async function openRetainedTransaction() {
    const lookup = retainedLookupRef.current;
    if (lookup?.status !== "ready" || !lookup.evidence || !lookup.fence) return;
    const { evidence, fence } = lookup;
    const token = invalidate(true);
    const signal = requestSignal();
    const opening = { scope: activityScope(lookup.scope), token, retained: true };
    activityOpening.current = opening;
    setPending("inspection");
    try {
      await checkSafeActivityFence(lookup.scope, fence, { signal });
      const recovered = await recoverRetainedTransaction(evidence, signal);
      signal.throwIfAborted();
      if (token !== revision.current || retainedLookupRef.current !== lookup) return;
      await inspect(recovered.proposal, {
        token,
        signal,
        activityFence: fence,
        retained: {
          evidence,
          signatures: recovered.signatures,
          key: lookup.key,
          invalidApprovals: recovered.invalidApprovals,
          unsupportedApprovals: recovered.unsupportedApprovals,
        },
      });
    } catch (failure) {
      if (token === revision.current)
        setError(
          signal.aborted
            ? "The transaction check was stopped. Retained evidence is unchanged."
            : failure instanceof AppError
              ? failure.message
              : "Retained evidence could not be checked against this Safe.",
        );
    } finally {
      if (activityOpening.current === opening) activityOpening.current = undefined;
      if (token === revision.current) setPending(undefined);
    }
  }

  async function openAccount(
    targetChain: number,
    targetAddress: string,
    name: string,
    remember: boolean,
    destination?: AppRoute & ({ kind: "account" } | { kind: "compose" }),
  ) {
    setRouteInvalid(false);
    setAccountSection(destination?.kind === "account" ? destination.section : "overview");
    setTransactionKind(destination?.kind === "account" ? destination.transactionKind : "pending");
    setTransactionHash(destination?.kind === "account" ? destination.hash : undefined);
    setIncomingReference(destination?.kind === "account" ? destination.incoming : undefined);
    setHistoryFilter(destination?.kind === "account" ? destination.historyFilter : undefined);
    setApprovalOwner(destination?.kind === "account" ? destination.owner : undefined);
    setNewTransactionOpen(false);
    setReceiveOpen(false);
    setSendToken(undefined);
    setDraft(initialDraft);
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    const token = invalidate(true);
    setSafe(undefined);
    clearProposal();
    setInspection(undefined);
    setWallet(undefined);
    setPending("safe");
    try {
      let normalized: string;
      try {
        normalized = safeAddress(targetAddress);
      } catch {
        throw new AppError(
          "Enter a valid Safe address. Mixed-case addresses need the correct checksum.",
        );
      }
      setAccountDisplayScope({ chainId: targetChain, safe: getAddress(normalized) });
      if (!chains.some((chain) => chain.chainId === targetChain))
        throw new AppError("Choose a configured network first.");
      const accountRoute =
        destination ??
        safeRoute({ chainId: targetChain, safe: safeAddress(normalized) }, "overview");
      if (!remember) {
        navigation.commit(accountRoute);
        setView("overview");
      }
      const result = await api.safe(targetChain, normalized, requestSignal());
      if (token !== revision.current) return;
      if (result.chainId !== targetChain || result.safe !== normalized)
        throw new AppError("The returned account does not match the Safe you requested.");
      const displayName = name.trim() || `Safe ${short(result.safe)}`;
      let newlySaved = false;
      const next = remember
        ? updateSafes((current) => {
            const existing = current.find(
              (entry) => entry.chainId === result.chainId && entry.safe === result.safe,
            );
            newlySaved = existing === undefined;
            return upsertSavedSafe(current, {
              chainId: targetChain,
              safe: result.safe,
              name: name.trim() || existing?.name || displayName,
            });
          })
        : savedSafes;
      const bookmark = next.find(
        (saved) => saved.chainId === targetChain && saved.safe === result.safe,
      );
      setActiveId(bookmark?.id);
      setSafe(result);
      setAccountDisplayScope({ chainId: result.chainId, safe: result.safe });
      setAddress(result.safe);
      setChainId(String(targetChain));
      setSafeName(remember ? (bookmark?.name ?? displayName) : displayName);
      setDraft(initialDraft);
      if (remember) navigation.commit(accountRoute);
      setView(destination?.kind === "compose" ? destination.view : "overview");
      setRenaming(false);
      if (newlySaved) startActivityImport([{ chainId: result.chainId, safe: result.safe }]);
    } catch (failure) {
      if (token === revision.current)
        setError(
          failure instanceof AppError ? failure.message : "Could not read this Safe. Try again.",
        );
    } finally {
      if (token === revision.current) setPending(undefined);
    }
  }
  async function loadSafe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await openAccount(Number(chainId), address, safeName, true);
  }
  function openSaved(saved: SavedSafe) {
    setActiveId(saved.id);
    setSafeName(saved.name);
    setAddress(saved.safe);
    setChainId(String(saved.chainId));
    setView("overview");
    void openAccount(saved.chainId, saved.safe, saved.name, false);
  }
  function openSafePicker() {
    setSafePickerPendingId(undefined);
    setSafePickerWarning(undefined);
    setSafePickerOpen(true);
  }
  function closeSafePicker() {
    setSafePickerOpen(false);
    setSafePickerPendingId(undefined);
    setSafePickerWarning(undefined);
  }
  function safeSelectionWarning(message: string) {
    setSafePickerPendingId(undefined);
    setSafePickerWarning(message);
    if (pickerVisible) setSafePickerOpen(true);
    else setError(message);
  }
  function chooseSavedSafe(id: string, confirmed = false) {
    if (!safePickerOpen) return;
    selectSavedSafe(id, confirmed);
  }
  function selectSavedSafe(id: string, confirmed = false) {
    // Re-read local bookmarks at the action boundary: a queued storage event or
    // stale confirmation must never revive an account removed in another tab.
    const persisted = loadSavedSafes();
    if (persisted.warning && !sessionBookmarks.current) {
      safeSelectionWarning(
        "Saved accounts could not be checked. Try again when browser storage is available.",
      );
      return;
    }
    const latest = sessionBookmarks.current ? savedSafes : persisted.safes;
    if (!sessionBookmarks.current) setSavedSafes(latest);
    const target = latest.find((entry) => entry.id === id);
    if (!target) {
      safeSelectionWarning("That Safe was removed from this browser. Choose another account.");
      return;
    }
    if (
      pickerVisible &&
      target.chainId === Number(chainId) &&
      target.safe.toLowerCase() === address.toLowerCase()
    ) {
      closeSafePicker();
      return;
    }
    if (hasUndownloadedApprovals && !confirmed) {
      setSafePickerWarning(undefined);
      setSafePickerPendingId(target.id);
      setSafePickerOpen(true);
      return;
    }
    closeSafePicker();
    openSaved(target);
  }
  function navigate(next: View, route?: AppRoute) {
    setRouteInvalid(false);
    if (next === "overview") {
      setTransactionHash(undefined);
      setIncomingReference(undefined);
      setHistoryFilter(undefined);
      setApprovalOwner(undefined);
    }
    if (route) navigation.commit(route);
    else if (next === "home") navigation.commit({ kind: "home" });
    else if (next === "manage") navigation.commit({ kind: "manage" });
    else if (safe && next === "overview")
      navigation.commit(safeRoute(safe, accountSection, transactionKind));
    else if (
      safe &&
      (next === "send" || next === "batch" || next === "contract" || next === "import")
    )
      navigation.commit({ kind: "compose", chainId: safe.chainId, safe: safe.safe, view: next });
    else if (next === "import") navigation.commit({ kind: "open" });
    if (next !== "send") {
      setContactSend(undefined);
      if (sendToken || sendAgainPrefill) setDraft(initialDraft);
      setSendToken(undefined);
      setSendAgainPrefill(undefined);
      setSendOrigin(undefined);
    }
    invalidate(true);
    clearProposal();
    setInspection(undefined);
    setView(next);
  }
  function leaveReview() {
    if (!proposal) return;
    if (proposalSource === "cancellation") {
      requestReviewExit({ kind: "account", section: "transactions" });
      return;
    }
    const destination =
      proposalSource === "activity"
        ? "overview"
        : proposalSource === "import"
          ? "import"
          : proposalSource === "batch"
            ? "batch"
            : proposalSource === "contract"
              ? "contract"
              : proposalSource === "settings"
                ? "overview"
                : "send";
    requestReviewExit({ kind: "back", destination });
  }
  function performReviewExit(intent: ReviewExitIntent) {
    if (intent.kind === "route") {
      setReviewExit(undefined);
      if (!navigation.resume()) visitRoute(intent.route);
    } else if (intent.kind === "home") goHome();
    else if (intent.kind === "add") addSafe();
    else if (intent.kind === "manage") manageSafes();
    else if (intent.kind === "account") {
      navigate("overview", safe ? safeRoute(safe, intent.section, transactionKind) : undefined);
      setAccountSection(intent.section);
      setTransactionHash(undefined);
      setIncomingReference(undefined);
      setHistoryFilter(undefined);
      setApprovalOwner(undefined);
    } else if (intent.kind === "new-transaction") {
      if (view !== "batch") navigate("overview");
      setNewTransactionOpen(true);
    } else navigate(intent.destination);
  }
  function showAccountSection(section: AccountSection) {
    if (view === "overview") {
      if (section !== accountSection && activityOpening.current) invalidate(true);
      setAccountSection(section);
      setTransactionHash(undefined);
      setIncomingReference(undefined);
      setHistoryFilter(undefined);
      setApprovalOwner(undefined);
      if (safe) navigation.commit(safeRoute(safe, section, transactionKind));
      setRenaming(false);
    } else requestReviewExit({ kind: "account", section });
  }
  function chooseTransaction(action: TransactionAction) {
    setNewTransactionOpen(false);
    if (action === "send") startNativeSend();
    else if (action === "batch" || action === "builder") startNativeBatch(action === "builder");
    else if (action === "contract") startContractInteraction();
    else openTransaction("overview");
  }
  function requestReviewExit(intent: ReviewExitIntent) {
    if (view === "review" && proposal && hasUndownloadedApprovals) {
      setReviewExit({ hash: proposal.safeTxHash, revision: revision.current, intent });
      return;
    }
    performReviewExit(intent);
  }
  function openTransaction(origin: "home" | "overview") {
    if (origin === "overview") {
      if (!safe) return;
      setImportOrigin({
        view: "overview",
        chainId: safe.chainId,
        safe: safe.safe,
        name: accountName,
      });
    } else setImportOrigin({ view: "home" });
    setImportText("");
    navigate("import", origin === "home" ? { kind: "open" } : undefined);
  }
  function leaveImporter() {
    if (importOrigin.view === "home") {
      goHome();
      return;
    }
    const origin = importOrigin;
    const bookmark = savedSafes.find(
      (saved) => saved.chainId === origin.chainId && saved.safe === origin.safe,
    );
    const name = bookmark?.name ?? origin.name;
    setActiveId(bookmark?.id);
    setSafeName(name);
    setAddress(origin.safe);
    setChainId(String(origin.chainId));
    if (safe?.chainId === origin.chainId && safe.safe === origin.safe) navigate("overview");
    else {
      setView("overview");
      void openAccount(origin.chainId, origin.safe, name, false);
    }
  }
  function startContractInteraction() {
    navigate("contract");
  }
  function reviewContract(call: EncodedContractCall) {
    if (!safe || !selectedChain || busy || walletBusy || call.chainId !== safe.chainId) return;
    setContractError(undefined);
    try {
      const next = callProposal(
        safe,
        { to: call.address, amount: "0", data: call.data },
        selectedChain,
      );
      setTokenReview(undefined);
      setContractDraft((previous) => ({ ...previous, evidence: call.evidence }));
      setContractReview({
        hash: next.safeTxHash,
        chainId: next.chainId,
        target: call.address,
        data: call.data,
        evidence: call.evidence,
      });
      setProposalSource("contract");
      void inspect(next, undefined, "contract");
    } catch {
      setContractError(
        "Could not prepare this contract call. Check the account and function inputs.",
      );
    }
  }
  function startNativeSend() {
    setContactSend(undefined);
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    setSendToken(undefined);
    navigate("send");
  }
  function startNativeBatch(importing: boolean) {
    batchImportFocus.current = importing;
    setBatchImportInitiallyOpen(importing);
    navigate("batch");
  }
  function changeBatchDraft(next: BatchDraft, expectedRevision: number, expectedScope: string) {
    if (
      busy ||
      walletBusy ||
      activeBatchScope.current !== expectedScope ||
      batchDraftRef.current.revision !== expectedRevision
    )
      return false;
    invalidate(true);
    clearProposal();
    setInspection(undefined);
    batchDraftRef.current = next;
    setBatchDraft(next);
    return true;
  }
  function reviewNativeBatch() {
    if (!safe || !selectedChain || busy || walletBusy) return;
    setNativeBatchError(undefined);
    try {
      const result = reviewBatchDraft(batchDraft, safe, selectedChain);
      setTokenReview(undefined);
      setContractReview(undefined);
      setNativeBatchReview({
        hash: result.proposal.safeTxHash,
        actions: result.actions,
        tokens: batchDraft.rows.map((row) => (row.kind === "token" ? row.snapshot : undefined)),
        contractCalls: batchDraft.rows.map((row) =>
          row.kind === "contract" ? row.call : undefined,
        ),
        total: result.total,
      });
      setProposalSource("batch");
      void inspect(result.proposal, undefined, "batch");
    } catch (failure) {
      invalidate(true);
      clearProposal();
      setInspection(undefined);
      setNativeBatchError(
        failure instanceof Error
          ? failure.message.slice(0, 300)
          : "Enter 2–8 valid CALL actions within the batch limits.",
      );
    }
  }
  function reviewSingleBuilderImport(source: ImportedBuilderSource): boolean {
    if (
      !safe ||
      !selectedChain ||
      busy ||
      walletBusy ||
      view !== "batch" ||
      activeBatchScope.current !== `${safe.chainId}:${safe.safe}`
    )
      return false;
    if (source.imported.actions.length !== 1)
      throw new AppError("Expected one imported call for direct Review.");
    const result = reviewSafeBuilderImport(source, safe);
    const transaction = result.proposal.transaction;
    setNativeBatchError(undefined);
    setSendToken(undefined);
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    setTokenReview(undefined);
    setContractReview(undefined);
    setNativeBatchReview(undefined);
    setDraft({
      to: transaction.to,
      amount: formatUnits(BigInt(transaction.value), selectedChain.nativeCurrencyDecimals),
      data: transaction.data,
    });
    setBuilderReview({ hash: result.proposal.safeTxHash, source: result.source });
    setProposalSource("compose");
    void inspect(result.proposal, undefined, "batch");
    return true;
  }
  function startTokenSend(snapshot: SafeTokenSnapshot) {
    if (!safe || snapshot.chainId !== safe.chainId || snapshot.safe !== safe.safe) return;
    setContactSend(undefined);
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    setSendToken({ ...snapshot });
    setDraft(initialDraft);
    navigate("send");
  }
  function manageSafes() {
    navigate("manage");
    setEditingSavedId(undefined);
    setSavedNameError(undefined);
  }
  function editSavedName(saved: SavedSafe) {
    setEditingSavedId(saved.id);
    setSavedNameDraft(saved.name);
    setSavedNameError(undefined);
  }
  function cancelSavedName() {
    setEditingSavedId(undefined);
    setSavedNameError(undefined);
  }
  function saveSavedName(event: FormEvent<HTMLFormElement>, saved: SavedSafe) {
    event.preventDefault();
    try {
      updateSafes((current) => renameSavedSafe(current, saved.id, savedNameDraft));
      setEditingSavedId(undefined);
      setSavedNameError(undefined);
      setFeedback("Account name saved in this browser.");
    } catch (failure) {
      setSavedNameError(
        failure instanceof AppError
          ? failure.message
          : "Choose an account name of 1 to 60 characters.",
      );
    }
  }
  function removeManagedSafe(saved: SavedSafe) {
    try {
      updateSafes((current) => removeSavedSafe(current, saved.id));
      void clearActivity(saved);
      if (editingSavedId === saved.id) cancelSavedName();
      setFeedback(`${saved.name} was removed from this browser.`);
      mainElement.current?.querySelector("h1")?.focus();
    } catch (failure) {
      setError(
        failure instanceof AppError
          ? failure.message
          : "Could not remove this bookmark. Try again.",
      );
    }
  }
  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeId) return;
    try {
      updateSafes((current) => renameSavedSafe(current, activeId, safeName));
      setRenaming(false);
    } catch (failure) {
      setError(failure instanceof AppError ? failure.message : "Choose a name for this Safe.");
    }
  }
  function forget() {
    if (!activeId) return;
    updateSafes((current) => removeSavedSafe(current, activeId));
    const removed = savedSafes.find((saved) => saved.id === activeId);
    if (removed) void clearActivity(removed);
    goHome();
  }
  async function copyValue(value: string, kind: "address" | "link" = "address") {
    const attempt = ++copyRevision.current;
    const token = revision.current;
    const scope = scopeRevision.current;
    const route = location.href;
    const current = () =>
      attempt === copyRevision.current &&
      token === revision.current &&
      scope === scopeRevision.current &&
      route === location.href;
    try {
      await navigator.clipboard.writeText(value);
      if (current()) setCopyNotice(kind === "address" ? "Address copied." : "Link copied.");
      return true;
    } catch {
      if (current())
        setError(
          kind === "address"
            ? "Could not copy the address. Select and copy it below."
            : "Could not copy the link. Copy it from your address bar.",
        );
      return false;
    }
  }

  async function inspect(
    next: SafeProposal,
    imported?: {
      token: number;
      signal: AbortSignal;
      recovery?: TransactionInputRecovery;
      approvals?: OwnerSignature[];
      activity?: ImportedActivityReview;
      activityFence?: ActivityFence;
      retained?: {
        evidence: RetainedTransaction;
        signatures: OwnerSignature[];
        key: string;
        invalidApprovals: number;
        unsupportedApprovals: number;
      };
      cancellationTarget?: SafeProposal;
    },
    feedbackTarget: "global" | "batch" | "send" | "contract" = "global",
    explicitGovernance?: SafeGovernancePlan,
    beforeAdmit?: () => void,
  ) {
    const governance =
      explicitGovernance ??
      (governanceReview?.plan.proposal.safeTxHash === next.safeTxHash
        ? governanceReview.plan
        : undefined);
    const cancellationTarget =
      imported?.cancellationTarget ??
      (cancellationReview?.hash === next.safeTxHash ? cancellationReview.target : undefined);
    const activityAdmission = imported?.activityFence !== undefined;
    const previousSignature = proposal?.safeTxHash === next.safeTxHash ? signature : undefined;
    const previousDownloadRequested =
      previousSignature !== undefined &&
      downloadedApprovals?.hash === next.safeTxHash &&
      downloadedApprovals.records.includes(
        `${previousSignature.owner}:${previousSignature.signature}`,
      );
    const token = imported?.token ?? invalidate(true);
    if (!imported) {
      setProposal(next);
      if (proposal?.safeTxHash !== next.safeTxHash) {
        setPeerCollection(undefined);
        setRecoveredEvidence(undefined);
        setActivityReview(undefined);
        if (!cancellationTarget) setCancellationReview(undefined);
        if (!governance) setGovernanceReview(undefined);
      }
      setInspection(undefined);
    }
    setPending("inspection");
    const signal = imported?.signal ?? requestSignal();
    try {
      signal.throwIfAborted();
      if (
        cancellationTarget &&
        createSafeCancellationProposal(cancellationTarget).safeTxHash !== next.safeTxHash
      )
        throw new AppError("The rejection proposal does not match the selected transaction.");
      const state = await inspectGovernanceProposal(next, signal, governance);
      signal.throwIfAborted();
      if (token !== revision.current) return;
      if (
        state.safe !== next.safe ||
        state.chainId !== next.chainId ||
        state.contractHash !== next.safeTxHash
      )
        throw new AppError("The account check does not match this transaction.");
      if (
        imported?.cancellationTarget &&
        proposalNonceRelation(next.transaction.nonce, state.nonce) === "stale"
      )
        throw new AppError(
          `Safe nonce ${next.transaction.nonce} has already been consumed. No rejection was prepared.`,
        );
      let importedApprovals: OwnerSignature[] | undefined;
      if (imported?.approvals) {
        const offerProposalOnly = () =>
          setHandoffProposalRecovery({ proposal: next, input: importText, revision: token });
        if (proposalNonceRelation(next.transaction.nonce, state.nonce) === "stale") {
          offerProposalOnly();
          throw new AppError(
            `This handoff uses consumed nonce ${next.transaction.nonce}; the Safe is now at nonce ${state.nonce}.`,
          );
        }
        try {
          importedApprovals = await verifyProposalApprovalHandoff(next, imported.approvals, state);
        } catch {
          signal.throwIfAborted();
          if (token !== revision.current) return;
          offerProposalOnly();
          throw new AppError(
            "This handoff has a duplicate, conflicting, wrong-proposal or non-owner approval.",
          );
        }
        signal.throwIfAborted();
        if (token !== revision.current) return;
      }
      const admit = () => {
        signal.throwIfAborted();
        if (token !== revision.current) return;
        beforeAdmit?.();
        if (activityAdmission && !imported?.retained) {
          const bookmarks = loadSavedSafes();
          if (
            bookmarks.warning ||
            !bookmarks.safes.some((entry) => activityScope(entry) === activityScope(next))
          )
            throw new AppError(
              "This Safe is no longer saved. Its imported transaction was not opened.",
            );
        }
        if (imported?.retained) {
          const lookup = retainedLookupRef.current;
          const bookmarks = loadSavedSafes();
          if (
            lookup?.key !== imported.retained.key ||
            lookup.status !== "ready" ||
            lookup.evidence !== imported.retained.evidence ||
            bookmarks.warning ||
            (lookup.wasSaved &&
              !bookmarks.safes.some((entry) => activityScope(entry) === activityScope(next)))
          )
            throw new AppError(
              "This retained transaction context changed. Open the current transaction again.",
            );
        }
        // Offline evidence and its historical approvals enter the review together only
        // after the ordinary fresh account/hash/helper checks have succeeded.
        if (imported) {
          setProposal(next);
          setProposalSource(
            imported.cancellationTarget
              ? "cancellation"
              : imported.activity || imported.retained
                ? "activity"
                : "import",
          );
          setSendToken(undefined);
          setTokenReview(undefined);
          setContractReview(undefined);
          setNativeBatchReview(undefined);
          setDownloadedApprovals(undefined);
          const importedSignatures =
            importedApprovals ??
            imported.activity?.signatures ??
            imported.retained?.signatures ??
            imported.recovery?.signatures;
          setPeerCollection(
            importedSignatures
              ? {
                  hash: next.safeTxHash,
                  // Keep an earlier locally verified approval for this owner. Imported bytes for
                  // the same canonical hash remain excluded from the peer collection.
                  entries: previousSignature
                    ? importedSignatures.filter((entry) => entry.owner !== previousSignature.owner)
                    : importedSignatures,
                }
              : undefined,
          );
          setActivityReview(imported.activity);
          setRetainedReview(
            imported.retained
              ? {
                  evidence: imported.retained.evidence,
                  invalidApprovals: imported.retained.invalidApprovals,
                  unsupportedApprovals: imported.retained.unsupportedApprovals,
                }
              : undefined,
          );
          setCancellationReview(
            cancellationTarget ? { hash: next.safeTxHash, target: cancellationTarget } : undefined,
          );
          setRecoveredEvidence(
            imported.recovery ? { hash: next.safeTxHash, recovery: imported.recovery } : undefined,
          );
          const bookmark = savedSafes.find(
            (saved) => saved.chainId === next.chainId && saved.safe === next.safe,
          );
          setActiveId(bookmark?.id);
          setSafeName(bookmark?.name ?? `Safe ${short(next.safe)}`);
          setAccountDisplayScope({ chainId: next.chainId, safe: next.safe });
        }
        setSafe(state);
        setView("review");
        navigation.commit(safeRoute(next, "transactions", "pending", next.safeTxHash));
        setInspection(state);
        const nonceRelation = proposalNonceRelation(next.transaction.nonce, state.nonce);
        // An already verified EOA approval still binds the same canonical hash.
        // Retain it only while the nonce is not consumed and the snapshot still admits its owner.
        if (
          previousSignature &&
          nonceRelation !== "stale" &&
          state.owners.includes(previousSignature.owner)
        ) {
          setSignature(previousSignature);
          // Restore only the existing marker for the exact approval admitted by this fresh
          // snapshot. Temporary clearing during inspection must not imply a new signature.
          if (previousDownloadRequested)
            setDownloadedApprovals((previous) => ({
              hash: next.safeTxHash,
              records: [
                ...new Set([
                  ...(previous?.hash === next.safeTxHash ? previous.records : []),
                  `${previousSignature.owner}:${previousSignature.signature}`,
                ]),
              ],
            }));
        }
        setChainId(String(next.chainId));
        setAddress(next.safe);
        setFeedback(
          nonceRelation === "current"
            ? reviewedTransactionMessage
            : nonceRelation === "queued"
              ? `Queued transaction checked: proposal nonce ${next.transaction.nonce}, current Safe ${state.nonce}. Review the queued assumptions before approval.`
              : `Nonce consumed: proposal ${next.transaction.nonce}, current Safe ${state.nonce}. Safu will not request another approval or execute it.`,
        );
        if (activityAdmission) activityOpening.current = undefined;
      };
      if (activityAdmission && imported.activityFence !== undefined)
        await admitSafeActivityScope(next, imported.activityFence, admit, { signal });
      else admit();
    } catch (failure) {
      // Activity Open owns its feedback; other inspections use their explicit target.
      if (activityAdmission) throw failure;
      if (token === revision.current) {
        const message =
          imported && signal.aborted
            ? "The transaction check was cancelled or took too long. Your input is unchanged."
            : failure instanceof AppError
              ? failure.message
              : "Could not inspect this transaction. Try again.";
        if (feedbackTarget === "batch") setNativeBatchError(message);
        else if (feedbackTarget === "send") setSendError(message);
        else if (feedbackTarget === "contract") setContractError(message);
        else setError(message);
      }
      if (explicitGovernance) throw failure;
    } finally {
      if (token === revision.current) setPending(undefined);
    }
  }

  function buildSendProposal(
    state: SafeStateSnapshot,
    currency: ConfiguredChains["chains"][number],
  ) {
    return sendToken
      ? createTokenTransferProposal({
          safe: governanceSnapshot(state),
          token: sendToken,
          recipient: draft.to,
          amount: draft.amount,
        })
      : callProposal(state, draft, currency);
  }

  function setSendProposalContext(next: SafeProposal) {
    if (sendToken) {
      const decoded = decodeFunctionData({ abi: erc20Abi, data: next.transaction.data });
      if (decoded.functionName !== "transfer")
        throw new AppError("Could not prepare this token transfer.");
      setTokenReview({
        hash: next.safeTxHash,
        snapshot: { ...sendToken },
        recipient: decoded.args[0],
        baseUnits: decoded.args[1].toString(),
      });
    } else setTokenReview(undefined);
    setProposalSource("compose");
  }

  async function compose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!safe || !selectedChain || busy || walletBusy) return;
    setSendError(undefined);
    let asynchronous: { token: number; signal: AbortSignal } | undefined;
    try {
      const marker = sendAgainPrefill;
      const contactMarker = contactSend;
      const requireContact = () => {
        if (contactMarker && !hasCurrentContactSend(contactMarker)) {
          clearProposal();
          setInspection(undefined);
          throw new AppError(
            "This contact or Safe context changed. Return to Contacts and choose Send again.",
          );
        }
      };
      requireContact();
      if (marker && !hasCurrentSendAgainSource(marker))
        throw new AppError(
          "This History snapshot changed. Return to History and choose the current record.",
        );
      // Refuse invalid input locally before starting the explicit account refresh.
      const prepared = buildSendProposal(safe, selectedChain);
      const token = invalidate(true);
      const signal = requestSignal();
      asynchronous = { token, signal };
      setPending("safe");
      const current = await api.safe(safe.chainId, safe.safe, signal);
      signal.throwIfAborted();
      if (token !== revision.current) return;
      if (current.chainId !== safe.chainId || current.safe !== safe.safe)
        throw new AppError("The fresh account check does not match the selected Safe.");
      if (marker && !hasCurrentSendAgainSource(marker))
        throw new AppError(
          "This History snapshot changed. Return to History and choose the current record.",
        );
      const next =
        current.nonce === safe.nonce ? prepared : buildSendProposal(current, selectedChain);
      if (marker) assertSendAgainCall(marker.prefill, next);
      requireContact();
      setSendProposalContext(next);
      await inspect(
        next,
        undefined,
        "send",
        undefined,
        marker || contactMarker
          ? () => {
              requireContact();
              if (!marker || hasCurrentSendAgainSource(marker)) return;
              clearProposal();
              setInspection(undefined);
              throw new AppError(
                "This History snapshot changed. Return to History and choose the current record.",
              );
            }
          : undefined,
      );
    } catch (failure) {
      if (
        asynchronous &&
        (asynchronous.token !== revision.current ||
          (asynchronous.signal.aborted &&
            asynchronous.signal.reason instanceof DOMException &&
            asynchronous.signal.reason.name === "AbortError"))
      )
        return;
      const message = asynchronous
        ? asynchronous.signal.aborted
          ? "The account refresh took too long. Your input is unchanged."
          : failure instanceof AppError
            ? failure.message
            : "Could not refresh this Safe. Your input is unchanged."
        : sendAgainPrefill && failure instanceof AppError
          ? failure.message
          : sendToken
            ? "Check the token recipient and amount. Use a positive plain decimal within the observed token precision; mixed-case addresses need a valid checksum."
            : failure instanceof AppError
              ? failure.message
              : "Check the transaction fields.";
      invalidate(true);
      setSendError(message);
    }
  }

  async function reviewGovernanceChange(change: SafeGovernanceChange) {
    if (!safe || busy || walletBusy) throw new AppError("Finish the current action first.");
    const target = { chainId: safe.chainId, safe: safe.safe };
    const token = invalidate(true);
    setPending("safe");
    const signal = requestSignal();
    try {
      const current = await api.safe(target.chainId, target.safe, signal);
      signal.throwIfAborted();
      if (token !== revision.current) throw new AppError("The selected account changed.");
      if (current.chainId !== target.chainId || current.safe !== target.safe)
        throw new AppError("The account check does not match the selected Safe.");
      let plan: SafeGovernancePlan;
      try {
        plan = createSafeGovernancePlan({ state: current, change });
      } catch (failure) {
        throw new AppError(
          failure instanceof Error
            ? failure.message
            : "This owner-policy change is invalid for the current Safe.",
        );
      }
      setGovernanceReview({ plan, invalid: false });
      setProposalSource("settings");
      await inspect(plan.proposal, undefined, "global", plan);
    } catch (failure) {
      if (token === revision.current) setPending(undefined);
      if (failure instanceof AppError) throw failure;
      throw new AppError(
        signal.aborted
          ? "The owner-policy refresh was cancelled or took too long. Your fields are unchanged."
          : "Could not refresh this Safe. Your fields are unchanged.",
      );
    }
  }

  async function importJson(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await importTransactionText(importText);
  }

  async function importTransactionText(text: string) {
    if (busy || walletBusy || chainsLoading) return;
    const token = invalidate(true);
    const signal = requestSignal();
    setPending("inspection");
    try {
      const next = await recoverTransactionInput(text, { signal });
      if (token !== revision.current || signal.aborted) return;
      if (!chains.some((chain) => chain.chainId === next.proposal.chainId))
        throw new AppError("This proposal's network is not configured in this app.");
      await inspect(next.proposal, {
        token,
        signal,
        ...(next.approvals ? { approvals: next.approvals } : {}),
        ...(next.recovery ? { recovery: next.recovery } : {}),
      });
    } catch (failure) {
      if (token === revision.current)
        setError(
          signal.aborted
            ? "The transaction check was cancelled or took too long. Your input is unchanged."
            : failure instanceof AppError
              ? failure.message
              : "Could not open this transaction file. Check the file and try again.",
        );
    } finally {
      if (token === revision.current) setPending(undefined);
    }
  }

  function openHandoffProposalOnly() {
    if (busy || walletBusy || chainsLoading) return;
    const recovery = handoffProposalRecovery;
    if (!recovery || recovery.revision !== revision.current || recovery.input !== importText) {
      setHandoffProposalRecovery(undefined);
      setError("This handoff input changed. Check the complete file again.");
      return;
    }
    const previousFocus = document.activeElement;
    const token = invalidate(true);
    handoffRecoveryFocus.current = { revision: token, previousFocus };
    const signal = requestSignal();
    void inspect(recovery.proposal, { token, signal });
  }

  function cancelTransactionInput() {
    if (pending === "file") {
      const input = mainElement.current?.querySelector<HTMLInputElement>(
        '[data-testid="proposal-file"]',
      );
      if (input) input.value = "";
    }
    invalidate(true);
    setFeedback("Transaction check cancelled. Your input is unchanged.");
    mainElement.current?.querySelector<HTMLInputElement>('[data-testid="proposal-file"]')?.focus();
  }

  async function readFile(file: File | undefined, input: HTMLInputElement) {
    if (!file) return;
    const token = invalidate(true);
    clearProposal();
    setInspection(undefined);
    if (file.size > MAX_JSON_BYTES) {
      input.value = "";
      setError("Transaction files must be 1 MiB or smaller. Your previous input is unchanged.");
      return;
    }
    setPending("file");
    const signal = requestSignal();
    let releaseRead: (() => void) | undefined;
    try {
      signal.throwIfAborted();
      const text = await new Promise<string>((finish, fail) => {
        const stopRead = () => fail(signal.reason);
        signal.addEventListener("abort", stopRead, { once: true });
        releaseRead = () => signal.removeEventListener("abort", stopRead);
        void file.text().then(finish, fail);
      });
      signal.throwIfAborted();
      if (token === revision.current) setImportText(text);
    } catch {
      if (token === revision.current) {
        input.value = "";
        setError("Could not read this file. Your previous input is unchanged.");
      }
    } finally {
      releaseRead?.();
      if (token === revision.current) setPending(undefined);
    }
  }

  function openWalletChooser(intent: "safe" | "import") {
    if (walletChoiceBlocked) return;
    walletChoiceTrigger.current =
      document.activeElement instanceof HTMLButtonElement ? document.activeElement : undefined;
    setWalletChoice(intent);
    discovery.current?.request();
  }

  function connectWallet() {
    if (!safe || collectingApprovals) return;
    openWalletChooser("safe");
  }

  function connectForImport() {
    openWalletChooser("import");
  }

  function chooseWallet(choice: InstalledWallet) {
    if (walletChoiceBlocked) return;
    const intent = walletChoice;
    connectionFocus.current?.release();
    connectionFocus.current = undefined;
    setWalletChoice(undefined);
    invalidate();
    scopeRevision.current++;
    selectedWalletRef.current = choice;
    setSelectedWallet(choice);
    setWallet(undefined);
    rememberImportOwner(undefined);
    if (walletRequestOpen.current) {
      setFeedback(
        "Wallet selected. Finish the open wallet request, then connect your selected wallet. Nothing is queued.",
      );
      return;
    }
    if (intent === "safe") void connectSelectedWallet(choice);
    else if (intent === "import") void connectSelectedForImport(choice);
  }

  function retainConnectionFocus(choice: InstalledWallet) {
    const trigger = walletChoiceTrigger.current;
    if (!trigger) return;
    // Closing the dialog cannot focus a disabled Connect button. Remember only
    // this attempt, and yield permanently to any subsequent page interaction.
    const target: ConnectionFocus = {
      trigger,
      provider: choice.provider,
      scope: scopeRevision.current,
      view,
      claimed: false,
      release() {
        document.removeEventListener("pointerdown", claim, true);
        document.removeEventListener("keydown", claim, true);
        document.removeEventListener("focusin", claim, true);
      },
    };
    function claim(event: Event) {
      if (event.type === "focusin" && (event.target === document.body || event.target === trigger))
        return;
      target.claimed = true;
    }
    document.addEventListener("pointerdown", claim, true);
    document.addEventListener("keydown", claim, true);
    document.addEventListener("focusin", claim, true);
    connectionFocus.current = target;
  }

  async function connectSelectedWallet(choice: InstalledWallet) {
    const selectedProvider = choice.provider;
    if (!safe || walletRequestOpen.current || collectingApprovals) return;
    retainConnectionFocus(choice);
    const target = safe;
    const scope = scopeRevision.current;
    invalidate();
    setPending("wallet");
    walletRequestOpen.current = true;
    setWalletBusy(true);
    let token: number | undefined;
    try {
      await selectedProvider.request({ method: "eth_requestAccounts" });
      if (scope !== scopeRevision.current) return;
      // Initial wallet permission may emit accountsChanged. Read the actual identity afterward.
      token = revision.current;
      const connected = await walletIdentity(selectedProvider);
      if (scope !== scopeRevision.current || token !== revision.current) return;
      if (connected.chainId !== target.chainId)
        throw new AppError(
          `Switch your wallet to chain ${target.chainId}, then reconnect. Safu will not switch networks automatically.`,
        );
      const state = await api.safe(target.chainId, target.safe, requestSignal());
      const current = await walletIdentity(selectedProvider);
      if (scope !== scopeRevision.current || token !== revision.current) return;
      if (state.safe !== target.safe || state.chainId !== target.chainId)
        throw new AppError("The account check does not match the selected Safe.");
      if (current.account !== connected.account || current.chainId !== connected.chainId)
        throw new AppError("The wallet account or network changed. Connect again.");
      setSafe(state);
      setWallet(connected);
      setFeedback(
        state.owners.includes(connected.account)
          ? ownerWalletConnectedMessage
          : "Wallet connected as network fee payer. Current owners must still supply the required approvals.",
      );
    } catch (failure) {
      if (scope === scopeRevision.current && (token === undefined || token === revision.current))
        setError(walletMessage(failure, "connect"));
    } finally {
      walletRequestOpen.current = false;
      setWalletBusy(false);
      if (scope === scopeRevision.current && (token === undefined || token === revision.current))
        setPending(undefined);
    }
  }

  async function connectSelectedForImport(choice: InstalledWallet) {
    const selectedProvider = choice.provider;
    if (walletRequestOpen.current) return;
    retainConnectionFocus(choice);
    const scope = scopeRevision.current;
    invalidate();
    rememberImportOwner(undefined);
    setPending("wallet");
    walletRequestOpen.current = true;
    setWalletBusy(true);
    let token: number | undefined;
    try {
      await selectedProvider.request({ method: "eth_requestAccounts" });
      if (scope !== scopeRevision.current) return;
      token = revision.current;
      const identity = await walletIdentity(selectedProvider);
      if (scope !== scopeRevision.current || token !== revision.current) return;
      rememberImportOwner(identity);
      setSafe(undefined);
      clearProposal();
      setInspection(undefined);
      setWallet(undefined);
      setActiveId(undefined);
      setView("discover");
    } catch (failure) {
      if (scope === scopeRevision.current && (token === undefined || token === revision.current))
        setError(walletMessage(failure, "connect"));
    } finally {
      walletRequestOpen.current = false;
      setWalletBusy(false);
      if (scope === scopeRevision.current && (token === undefined || token === revision.current))
        setPending(undefined);
    }
  }

  async function saveDiscoveredSafes(owner: string, entries: SavedSafeInput[]) {
    if (
      !provider ||
      selectedWalletRef.current?.provider !== provider ||
      walletContext.current.importOwner?.account !== owner
    )
      throw new AppError("Reconnect your wallet before importing.");
    const token = revision.current;
    const identity = await walletIdentity(provider);
    if (token !== revision.current || identity.account !== owner)
      throw new AppError("Your wallet changed. The import was discarded.");
    let added: SavedSafe[] = [];
    updateSafes((current) => {
      const next = mergeImportedSafes(current, entries);
      added = next.filter((entry) => !current.some((saved) => saved.id === entry.id));
      return next;
    });
    if (added.length) startActivityImport(added);
  }

  async function sign() {
    if (!provider || !proposal || !wallet || walletRequestOpen.current || collectingApprovals)
      return;
    const token = invalidate();
    setPending("signature");
    walletRequestOpen.current = true;
    setWalletBusy(true);
    const governance =
      governanceReview?.plan.proposal.safeTxHash === proposal.safeTxHash
        ? governanceReview.plan
        : undefined;
    try {
      const result = await signOwnerProposal({
        provider,
        proposal,
        wallet,
        inspect: () => inspectGovernanceProposal(proposal, requestSignal(), governance),
        isCurrent: () => token === revision.current,
      });
      if (token !== revision.current) return;
      setSignature(result.signature);
      setInspection(result.inspection);
      setSafe(result.inspection);
      setFeedback(
        "Owner signature verified. Export the approval file to continue with another client.",
      );
    } catch (failure) {
      if (token === revision.current) setError(walletMessage(failure, "sign"));
    } finally {
      walletRequestOpen.current = false;
      setWalletBusy(false);
      if (token === revision.current) setPending(undefined);
    }
  }

  function rememberSubmission(next: TrackedSubmission | undefined) {
    outcomeController.current?.abort();
    outcomeRevision.current++;
    setCheckingSubmission(false);
    submissionRef.current = next;
    setSubmission(next);
    setSubmissionWarning(saveSubmission(next?.record).warning);
  }

  function recordApprovalExport(entries: readonly OwnerSignature[]) {
    if (!proposal) return;
    const retained = [...(signature ? [signature] : []), ...peerEntries];
    const identities = new Set(retained.map((entry) => `${entry.owner}:${entry.signature}`));
    setDownloadedApprovals((previous) => ({
      hash: proposal.safeTxHash,
      records: [
        ...new Set([
          ...(previous?.hash === proposal.safeTxHash ? previous.records : []),
          ...entries.map((entry) => `${entry.owner}:${entry.signature}`),
        ]),
      ].filter((identity) => identities.has(identity)),
    }));
  }

  function changeApprovals(entries: OwnerSignature[]) {
    if (!proposal) return;
    invalidate();
    setPeerCollection({ hash: proposal.safeTxHash, entries });
  }

  async function simulateExecution(automatic?: { signal: AbortSignal; isCurrent: () => boolean }) {
    if (!provider || !proposal || !wallet || executionBlocked || walletRequestOpen.current) {
      if (automatic) throw new AppError("Execution context changed.");
      return;
    }
    const token = invalidate();
    const request = requestSignal();
    const signal = automatic ? AbortSignal.any([request, automatic.signal]) : request;
    const current = () =>
      token === revision.current && !signal.aborted && (automatic?.isCurrent() ?? true);
    automaticPreparationActive.current = automatic !== undefined;
    walletRequestOpen.current = true;
    setWalletBusy(true);
    setExecutionPhase("checking");
    const governance =
      governanceReview?.plan.proposal.safeTxHash === proposal.safeTxHash
        ? governanceReview.plan
        : undefined;
    try {
      const plan = await prepareBrowserExecution({
        provider,
        proposal,
        signatures: executionSignatures,
        wallet,
        inspect: () => inspectGovernanceProposal(proposal, signal, governance),
        simulate: (body) => simulateGovernanceProposal(body, signal, governance),
        isCurrent: current,
      });
      if (!current()) return;
      setInspection({
        ...plan.simulation.state,
        ...(plan.simulation.nativeBatchRuntime
          ? { nativeBatchRuntime: plan.simulation.nativeBatchRuntime }
          : {}),
      });
      setSafe(plan.simulation.state);
      setExecutionPlan(plan);
      setExecutionPhase("checked");
    } catch (failure) {
      if (!current()) {
        if (automatic) throw failure;
        return;
      }
      setExecutionPhase("idle");
      setExecutionError(
        failure instanceof AppError
          ? failure.message
          : "Execution could not be checked. No transaction was submitted.",
      );
      if (automatic) throw failure;
    } finally {
      if (automatic && signal.aborted && token === revision.current) {
        setExecutionPhase("idle");
        setExecutionError(
          "The execution check was interrupted. Use Check again to retry. Nothing was submitted.",
        );
      }
      automaticPreparationActive.current = false;
      walletRequestOpen.current = false;
      setWalletBusy(false);
    }
  }

  async function executeTransaction() {
    if (
      !provider ||
      !proposal ||
      !wallet ||
      !executionPlan ||
      executionBlocked ||
      walletRequestOpen.current
    )
      return;
    const reviewed = executionPlan;
    const token = invalidate();
    const signal = requestSignal();
    walletRequestOpen.current = true;
    setWalletBusy(true);
    setExecutionPhase("checking");
    const governance =
      governanceReview?.plan.proposal.safeTxHash === proposal.safeTxHash
        ? governanceReview.plan
        : undefined;
    try {
      const result = await submitBrowserExecution(
        {
          provider,
          proposal,
          signatures: executionSignatures,
          wallet,
          inspect: () => inspectGovernanceProposal(proposal, signal, governance),
          simulate: (body) => simulateGovernanceProposal(body, signal, governance),
          isCurrent: () => token === revision.current,
        },
        reviewed,
        (plan) => {
          rememberSubmission({
            record: {
              schemaVersion: "safu.submission.v1",
              status: "wallet-pending",
              chainId: plan.proposal.chainId,
              safe: plan.proposal.safe,
              safeTxHash: plan.proposal.safeTxHash,
              sender: plan.simulation.sender,
            },
            status: "unverified",
            message: "A wallet submission request is open. Its outcome is not known yet.",
          });
          setExecutionPhase("waiting-wallet");
        },
      );
      if (result.status === "changed") {
        if (token !== revision.current) return;
        setInspection({
          ...result.plan.simulation.state,
          ...(result.plan.simulation.nativeBatchRuntime
            ? { nativeBatchRuntime: result.plan.simulation.nativeBatchRuntime }
            : {}),
        });
        setSafe(result.plan.simulation.state);
        setExecutionPlan(result.plan);
        setExecutionPhase("checked");
        setExecutionError(
          "Execution conditions changed. Review the new simulation, then explicitly choose Execute with wallet again. Nothing was submitted.",
        );
        return;
      }
      // An accepted hash belongs to the submitted context even after navigation.
      rememberSubmission({
        record: {
          schemaVersion: "safu.submission.v1",
          status: "submitted",
          chainId: result.plan.proposal.chainId,
          safe: result.plan.proposal.safe,
          transactionHash: result.transactionHash,
        },
        plan: result.plan,
        status: "pending",
      });
      if (token === revision.current) setExecutionPhase("idle");
    } catch (failure) {
      if (failure instanceof WalletSubmissionError && failure.kind === "rejected") {
        rememberSubmission(undefined);
      } else if (failure instanceof WalletSubmissionError && failure.kind === "unknown") {
        const attempt = submissionRef.current;
        if (attempt?.record.status === "wallet-pending") {
          const next = {
            ...attempt,
            message:
              "The wallet request ended without a usable transaction hash. It may have submitted. Check your wallet before acknowledging this attempt; Safu will not retry it.",
          };
          submissionRef.current = next;
          setSubmission(next);
        }
      }
      if (token === revision.current) {
        setExecutionPhase("idle");
        setExecutionError(
          failure instanceof AppError
            ? failure.message
            : "Execution preparation failed. Check the submission status before trying again.",
        );
      }
    } finally {
      // Never unlock merely because the user navigated or a request timed out.
      walletRequestOpen.current = false;
      setWalletBusy(false);
    }
  }

  function acknowledgeSubmission() {
    if (walletRequestOpen.current || checkingSubmission) return;
    rememberSubmission(undefined);
    invalidate();
    setFeedback(
      "Reference cleared from this tab. Check your wallet before preparing any further attempt.",
    );
  }

  async function checkSubmission(automatic?: {
    key: string;
    signal: AbortSignal;
    isCurrent: () => boolean;
  }): Promise<SubmissionOutcome> {
    const tracked = submissionRef.current;
    if (!tracked || tracked.record.status !== "submitted" || checkingSubmission)
      throw new AppError("A submission check is already running or unavailable.");
    const expectedKey = `${tracked.record.chainId}:${tracked.record.safe}:${tracked.record.transactionHash}`;
    if (automatic && automatic.key !== expectedKey)
      throw new AppError("Submission context changed.");
    const reference = tracked.record;
    const policyScope = scopeRevision.current;
    const governance =
      tracked.plan &&
      governanceReview?.plan.proposal.safeTxHash === tracked.plan.proposal.safeTxHash
        ? governanceReview.plan
        : undefined;
    const token = ++outcomeRevision.current;
    outcomeController.current?.abort();
    const control = new AbortController();
    outcomeController.current = control;
    setCheckingSubmission(true);
    const current = () =>
      token === outcomeRevision.current &&
      submissionRef.current?.record === reference &&
      !control.signal.aborted &&
      (automatic?.isCurrent() ?? true);
    const update = (next: TrackedSubmission) => {
      if (!current()) throw new AppError("Submission context changed.");
      submissionRef.current = next;
      setSubmission(next);
    };
    try {
      const signal = AbortSignal.any([
        control.signal,
        ...(automatic ? [automatic.signal] : []),
        AbortSignal.timeout(25_000),
      ]);
      const result = await api.execution(
        {
          chainId: reference.chainId,
          safe: reference.safe,
          transactionHash: reference.transactionHash,
        },
        signal,
      );
      if (!current()) throw new AppError("Submission context changed.");
      if (
        result.chainId !== reference.chainId ||
        result.safe !== reference.safe ||
        result.transactionHash !== reference.transactionHash
      )
        throw new AppError("The transaction lookup returned a different reference.");
      if (!tracked.plan) {
        update({
          ...tracked,
          status: "unverified",
          blockNumber: undefined,
          message: missingSubmissionPlanMessage,
        });
        return "unverified";
      }
      if (result.status === "pending") {
        update({
          ...tracked,
          status: "pending",
          blockNumber: undefined,
          message:
            "No included transaction was found. This does not establish failure; check again or inspect your wallet.",
        });
        return "pending";
      }
      if (result.status === "unverified") {
        update({
          ...tracked,
          status: "unverified",
          blockNumber: undefined,
          message:
            "The read service could not establish consistent transaction and receipt evidence. Keep the hash and check again.",
        });
        return "unverified";
      }
      const { transaction, receipt } = result;
      const plan = tracked.plan;
      if (
        transaction.hash !== reference.transactionHash ||
        receipt.transactionHash !== reference.transactionHash ||
        transaction.from !== plan.simulation.sender ||
        transaction.to !== plan.proposal.safe ||
        transaction.input !== plan.simulation.data ||
        transaction.value !== "0" ||
        receipt.blockNumber !== transaction.blockNumber ||
        receipt.blockHash !== transaction.blockHash
      ) {
        update({
          ...tracked,
          status: "unverified",
          blockNumber: undefined,
          message:
            "The included transaction does not match the reviewed sender, Safe, input, value or receipt context. The Safe outcome is unverified.",
        });
        return "unverified";
      }
      const outcome = readSafeExecutionOutcome(plan.proposal, plan.simulation.state.version, {
        status: receipt.status,
        transactionHash: receipt.transactionHash,
        logs: receipt.logs.map((log) => ({ ...log, removed: log.removed ?? false })),
      });
      const feesChanged =
        transaction.gas !== plan.simulation.gas ||
        transaction.gasPrice !== plan.simulation.gasPrice;
      let policyReadback = "";
      if (
        (outcome.status === "included" || outcome.status === "inner-failure") &&
        (governance ||
          (policyScope === scopeRevision.current &&
            safe?.chainId === reference.chainId &&
            safe.safe === reference.safe))
      ) {
        try {
          const observed = await api.safe(reference.chainId, reference.safe, signal);
          signal.throwIfAborted();
          if (!current()) throw new AppError("Submission context changed.");
          if (observed.chainId !== reference.chainId || observed.safe !== reference.safe)
            throw new AppError("The owner-policy read returned a different Safe.");
          if (BigInt(observed.blockNumber) < BigInt(transaction.blockNumber))
            throw new AppError("The account observation predates the included transaction.");
          if (governance)
            policyReadback = ` Fresh policy observed at block ${observed.blockNumber}: threshold ${observed.threshold} of ${observed.owners.length}.`;
          // Submission checks survive navigation; optional account updates belong
          // only to the same selected account generation that started this check.
          if (
            policyScope === scopeRevision.current &&
            safe?.chainId === observed.chainId &&
            safe.safe === observed.safe
          ) {
            if (!acceptsActivityState(safeDisplayRef.current, observed))
              throw new AppError("A newer account observation is already displayed.");
            safeDisplayRef.current = observed;
            setSafe(observed);
            setStaleSafeSnapshot(undefined);
            if (governance) setInspection(undefined);
          }
        } catch (failure) {
          if (!current()) throw failure;
          if (
            policyScope === scopeRevision.current &&
            safe?.chainId === reference.chainId &&
            safe.safe === reference.safe
          )
            setStaleSafeSnapshot(safe);
          policyReadback =
            governance && outcome.status === "included"
              ? " ExecutionSuccess was checked, but the current owner policy could not be refreshed."
              : " The Safe outcome was checked, but account details could not be refreshed. Check status again to refresh them.";
        }
      }
      update({
        ...tracked,
        status: outcome.status,
        blockNumber: transaction.blockNumber,
        message:
          outcome.status === "unverified"
            ? "The transaction matches the reviewed intent, but unique Safe outcome evidence is missing or inconsistent."
            : feesChanged
              ? `The included gas limit or gas price differs from the simulation. The transaction intent and Safe outcome were checked independently.${policyReadback}`
              : `The included transaction matches the reviewed sender, Safe, input and value.${policyReadback}`,
      });
      return outcome.status;
    } catch (failure) {
      if (automatic?.signal.aborted || !current()) throw failure;
      update({
        ...tracked,
        status: "unverified",
        blockNumber: undefined,
        message:
          "Status could not be verified. Keep the hash and check your wallet or try another status check. Nothing was resubmitted.",
      });
      if (automatic) throw failure;
      return "unverified";
    } finally {
      if (token === outcomeRevision.current) setCheckingSubmission(false);
    }
  }

  const selectedChain = chains.find((chain) => chain.chainId === Number(chainId));
  const sendBalance =
    safe && selectedChain?.chainId === safe.chainId && safe.safe === address
      ? sendToken
        ? sendToken.chainId === safe.chainId &&
          sendToken.safe === safe.safe &&
          sendToken.balance !== null &&
          sendToken.decimals !== null
          ? { units: sendToken.balance, decimals: sendToken.decimals }
          : undefined
        : balanceState === "ready" &&
            balance?.chainId === safe.chainId &&
            balance.safe === safe.safe
          ? { units: balance.balance, decimals: selectedChain.nativeCurrencyDecimals }
          : undefined
      : undefined;
  const maximumSendAmount =
    sendBalance && BigInt(sendBalance.units) > 0n
      ? formatUnits(BigInt(sendBalance.units), sendBalance.decimals)
      : undefined;
  const proposalChain = chains.find((chain) => chain.chainId === proposal?.chainId);
  const activeGovernanceReview =
    proposal && governanceReview?.plan.proposal.safeTxHash === proposal.safeTxHash
      ? governanceReview
      : undefined;
  const governancePolicyChanged = activeGovernanceReview?.invalid === true;
  const nativeBatchProof =
    executionPlan?.proposal.safeTxHash === proposal?.safeTxHash
      ? executionPlan?.simulation.nativeBatchRuntime
      : inspection?.nativeBatchRuntime;
  const matchingInspection =
    proposal &&
    inspection?.safe === proposal.safe &&
    inspection.chainId === proposal.chainId &&
    inspection.contractHash === proposal.safeTxHash
      ? inspection
      : undefined;
  const approvalNonceRelation =
    proposal && matchingInspection
      ? proposalNonceRelation(proposal.transaction.nonce, matchingInspection.nonce)
      : undefined;
  const executionNonceReason = proposal
    ? !matchingInspection
      ? "Refresh the account check before simulating execution."
      : approvalNonceRelation === "queued"
        ? `This queued proposal cannot execute until Safe nonce ${proposal.transaction.nonce} is current.`
        : approvalNonceRelation === "stale"
          ? `Safe nonce ${proposal.transaction.nonce} has been consumed. This proposal cannot execute.`
          : !matchingInspection.nonceMatches ||
              matchingInspection.nonce !== proposal.transaction.nonce
            ? "Refresh the inconsistent nonce check before simulating execution."
            : undefined
    : undefined;
  const walletWrongChain =
    wallet !== undefined && proposal !== undefined && wallet.chainId !== proposal.chainId;
  const walletNotOwner =
    wallet !== undefined && safe !== undefined && !safe.owners.includes(wallet.account);
  const signBlocked =
    !proposal ||
    !wallet ||
    !safe ||
    walletWrongChain ||
    walletNotOwner ||
    walletBusy ||
    collectingApprovals ||
    pending !== undefined ||
    governancePolicyChanged ||
    approvalNonceRelation === undefined ||
    approvalNonceRelation === "stale";
  const busy = pending !== undefined || collectingApprovals;

  const peerEntries =
    proposal && peerCollection?.hash === proposal.safeTxHash ? peerCollection.entries : [];
  const retainedApprovals = [
    ...(signature ? [signature] : []),
    ...peerEntries.filter((entry) => entry.owner !== signature?.owner),
  ];
  const hasUndownloadedApprovals =
    proposal !== undefined &&
    retainedApprovals.some(
      (entry) =>
        downloadedApprovals?.hash !== proposal.safeTxHash ||
        !downloadedApprovals.records.includes(`${entry.owner}:${entry.signature}`),
    );
  const currentOwners = inspection?.owners ?? [];
  const executionSignatures = [
    ...(signature ? [signature] : []),
    ...peerEntries.filter((entry) => entry.owner !== signature?.owner),
  ].filter((entry) => currentOwners.includes(entry.owner));
  const navigation = useAccountNavigation(
    visitRoute,
    (route) => requestReviewExit({ kind: "route", route }),
    hasUndownloadedApprovals,
    () => {
      routeStarted.current = true;
      copyRevision.current++;
      setCopyNotice(undefined);
    },
  );
  useEffect(() => {
    if (chainsLoading || routeStarted.current) return;
    routeStarted.current = true;
    const route = parseRoute(`${location.pathname}${location.search}${location.hash}`);
    if (route.kind !== "home") visitRoute(route);
  }, [chainsLoading]);

  function visitRoute(route: ParsedRoute) {
    setContactSend(undefined);
    routeStarted.current = true;
    setNewTransactionOpen(false);
    setReceiveOpen(false);
    setReviewExit(undefined);
    if (sendAgainPrefill) {
      setDraft(initialDraft);
      setSendToken(undefined);
    }
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    if (route.kind === "invalid") {
      invalidate(true);
      clearProposal();
      setSafe(undefined);
      setAccountDisplayScope(undefined);
      setInspection(undefined);
      setView("home");
      setRouteInvalid(true);
      return;
    }
    setRouteInvalid(false);
    if (route.kind === "compose" && route.view === "import")
      setImportOrigin({
        view: "overview",
        chainId: route.chainId,
        safe: route.safe,
        name:
          savedSafes.find((entry) => entry.chainId === route.chainId && entry.safe === route.safe)
            ?.name ?? `Safe ${short(route.safe)}`,
      });
    if (route.kind === "home") {
      goHome();
      return;
    }
    if (route.kind === "import") {
      addSafe();
      return;
    }
    if (route.kind === "open") {
      openTransaction("home");
      return;
    }
    if (route.kind === "manage") {
      manageSafes();
      return;
    }
    if (safe?.chainId === route.chainId && safe.safe === route.safe) {
      setAccountDisplayScope({ chainId: safe.chainId, safe: safe.safe });
      invalidate(true);
      clearProposal();
      setInspection(undefined);
      if (sendToken) setDraft(initialDraft);
      setSendToken(undefined);
      if (route.kind === "account") {
        setAccountSection(route.section);
        setTransactionKind(route.transactionKind);
        setTransactionHash(route.hash);
        setIncomingReference(route.incoming);
        setHistoryFilter(route.historyFilter);
        setApprovalOwner(route.owner);
        setView("overview");
      } else setView(route.view);
      navigation.commit(route, true);
      return;
    }
    const saved = loadSavedSafes().safes.find(
      (entry) => entry.chainId === route.chainId && entry.safe === route.safe,
    );
    setActiveId(saved?.id);
    setAddress(route.safe);
    setChainId(String(route.chainId));
    setSafeName(saved?.name ?? `Safe ${short(route.safe)}`);
    setView("overview");
    if (!chainsLoading && chains.length > 0)
      void openAccount(route.chainId, route.safe, saved?.name ?? "", false, route);
  }
  function accountLink(event: MouseEvent<HTMLAnchorElement>, action: () => void) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    event.currentTarget.focus();
    action();
  }
  function showTransaction(
    kind: TransactionKind,
    hash?: SafeProposal["safeTxHash"],
    owner?: SafeStateSnapshot["safe"],
  ) {
    if (!safe) return;
    if (activityOpening.current) invalidate(true);
    setAccountSection("transactions");
    setTransactionKind(kind);
    setTransactionHash(hash);
    setIncomingReference(undefined);
    setHistoryFilter(undefined);
    setApprovalOwner(owner);
    navigation.commit(safeRoute(safe, "transactions", kind, hash, owner));
  }
  function showIncoming(reference: SafeTransferActivityReference) {
    if (!safe || reference.chainId !== safe.chainId || reference.safe !== safe.safe) return;
    if (activityOpening.current) invalidate(true);
    setAccountSection("transactions");
    setTransactionKind("history");
    setTransactionHash(undefined);
    setApprovalOwner(undefined);
    setIncomingReference(reference);
    setHistoryFilter(undefined);
    navigation.commit(incomingRoute(reference));
  }
  function showHistoryFilter(filter: HistoryFilter | undefined) {
    if (!safe || transactionKind !== "history" || transactionHash || incomingReference) return;
    const route = historyRoute(safe, filter);
    navigation.commit(route);
    setHistoryFilter(route.historyFilter);
  }
  function hasCurrentSendAgainSource(marker: NonNullable<typeof sendAgainPrefill>) {
    if (!safe || activityScope(marker.prefill.candidate) !== activityScope(safe)) return false;
    const bookmarks = loadSavedSafes();
    if (
      bookmarks.warning ||
      !bookmarks.safes.some((entry) => activityScope(entry) === activityScope(safe))
    )
      return false;
    const stored = loadSafeActivity();
    if (
      stored.warning ||
      stored.generation !== marker.generation ||
      safeActivityScopeState(stored, safe).epoch !== marker.epoch
    )
      return false;
    const matches = (candidate: SafeImportPage) =>
      candidate.kind === marker.page.kind &&
      candidate.offset === marker.page.offset &&
      candidate.retrievedAt === marker.page.retrievedAt &&
      candidate.rows.some(
        (entry) =>
          entry.proposal.safeTxHash === marker.prefill.candidate.sourceHash &&
          entry.source.isExecuted &&
          entry.source.isSuccessful === true &&
          JSON.stringify(entry.source) === marker.source,
      );
    return (
      stored.accounts.some(
        (account) =>
          activityScope(account) === activityScope(safe) && activityPages(account).some(matches),
      ) ||
      (!activityRetentionRef.current?.downloadOnly &&
        activityRetentionRef.current?.pages.some(
          (page) => activityScope(page) === activityScope(safe) && matches(page),
        ) === true)
    );
  }
  function startSendAgain(row: SafeImportRow, page: SafeImportPage) {
    if (
      !safe ||
      !selectedChain ||
      busy ||
      walletBusy ||
      hasUndownloadedApprovals ||
      proposal ||
      view !== "overview" ||
      accountSection !== "transactions" ||
      (transactionKind !== "history" && transactionHash !== row.proposal.safeTxHash) ||
      incomingReference ||
      page.kind !== "history" ||
      !row.source.isExecuted ||
      row.source.isSuccessful !== true ||
      activityScope(page) !== activityScope(safe) ||
      activityScope(row.proposal) !== activityScope(safe)
    )
      return;
    const candidate = classifySendAgain(row.proposal);
    const prefill = candidate
      ? prepareSendAgain(candidate, selectedChain, knownTokenSnapshots)
      : undefined;
    const stored = loadSafeActivity();
    if (!prefill || stored.warning || stored.generation === undefined) return;
    const marker = {
      prefill,
      generation: stored.generation,
      epoch: safeActivityScopeState(stored, safe).epoch,
      page: { kind: page.kind, offset: page.offset, retrievedAt: page.retrievedAt },
      source: JSON.stringify(row.source),
    };
    if (!hasCurrentSendAgainSource(marker)) return;
    const origin =
      transactionHash === row.proposal.safeTxHash
        ? safeRoute(safe, "transactions", "history", transactionHash, approvalOwner)
        : historyRoute(safe, historyFilter);
    invalidate(true);
    clearProposal();
    setInspection(undefined);
    setDraft({ ...prefill.draft });
    setSendToken(prefill.token ? { ...prefill.token } : undefined);
    setSendAgainPrefill(marker);
    setContactSend(undefined);
    setSendOrigin(origin);
    navigation.commit({ kind: "compose", chainId: safe.chainId, safe: safe.safe, view: "send" });
    setView("send");
  }
  function currentContact(expected: Contact) {
    const stored = loadContacts();
    return (
      !stored.warning &&
      stored.contacts.some(
        (contact) =>
          contact.chainId === expected.chainId &&
          contact.address === expected.address &&
          contact.name === expected.name,
      )
    );
  }
  function hasCurrentContactSend(marker: { contact: Contact; safe: string }) {
    const observed = safeDisplayRef.current;
    const route = parseRoute(`${location.pathname}${location.search}${location.hash}`);
    return (
      observed?.chainId === marker.contact.chainId &&
      observed.safe === marker.safe &&
      route.kind === "compose" &&
      route.view === "send" &&
      route.chainId === marker.contact.chainId &&
      route.safe === marker.safe &&
      currentContact(marker.contact)
    );
  }
  function startContactSend(input: Contact, session: ContactsSession) {
    const contact = contactSchema.parse(input);
    const route = parseRoute(`${location.pathname}${location.search}${location.hash}`);
    const observed = safeDisplayRef.current;
    if (
      !safe ||
      !observed ||
      activityScope(observed) !== activityScope(safe) ||
      !selectedChain ||
      selectedChain.chainId !== safe.chainId ||
      contact.chainId !== safe.chainId ||
      busy ||
      walletBusy ||
      proposal ||
      hasUndownloadedApprovals ||
      view !== "overview" ||
      accountSection !== "contacts" ||
      route.kind !== "account" ||
      route.section !== "contacts" ||
      route.chainId !== safe.chainId ||
      route.safe !== safe.safe
    )
      throw new AppError(
        "Return to Contacts for the current Safe and network before choosing Send.",
      );
    if (!currentContact(contact))
      throw new AppError(
        "This saved contact changed or could not be read. Review Contacts and choose Send again.",
      );
    const origin = safeRoute(safe, "contacts");
    invalidate(true);
    clearProposal();
    setInspection(undefined);
    setDraft({ ...initialDraft, to: contact.address });
    setSendToken(undefined);
    setSendAgainPrefill(undefined);
    setContactSend({ contact: { ...contact }, safe: safe.safe });
    setContactsReturn({ scope: activityScope(safe), session });
    setSendOrigin(origin);
    navigation.commit({ kind: "compose", chainId: safe.chainId, safe: safe.safe, view: "send" });
    setView("send");
  }
  function leaveSend() {
    const origin = sendOrigin;
    if (sendAgainPrefill || origin?.section === "contacts") {
      setDraft(initialDraft);
      setSendToken(undefined);
    }
    setContactSend(undefined);
    setSendAgainPrefill(undefined);
    setSendOrigin(undefined);
    if (origin && safe && activityScope(origin) === activityScope(safe)) visitRoute(origin);
    else navigate("overview");
  }
  const quorumCollected =
    matchingInspection !== undefined &&
    proposal !== undefined &&
    matchingInspection.nonceMatches &&
    matchingInspection.nonce === proposal.transaction.nonce &&
    executionSignatures.length >= matchingInspection.threshold;
  const walletApprovalCollected =
    wallet !== undefined &&
    matchingInspection !== undefined &&
    matchingInspection.owners.includes(wallet.account) &&
    retainedApprovals.some((entry) => entry.owner === wallet.account);
  useEffect(() => {
    setOwnerDisclosure((previous) =>
      proposal
        ? previous?.hash === proposal.safeTxHash
          ? previous
          : { hash: proposal.safeTxHash, open: !quorumCollected }
        : undefined,
    );
  }, [proposal?.safeTxHash, quorumCollected]);
  const executionBlocked = !proposal
    ? "Review a proposal first."
    : (browserExecutionPolicyReason(proposal) ??
      (governancePolicyChanged
        ? governancePolicyChangedMessage
        : submission
          ? "Resolve or acknowledge the previous submission reference before preparing another attempt."
          : executionNonceReason
            ? executionNonceReason
            : !provider || !wallet
              ? "Connect a wallet to pay network fees. It does not need to be a Safe owner."
              : wallet.chainId !== proposal.chainId
                ? "Connect your wallet on the proposal network."
                : !matchingInspection
                  ? "Refresh the account check before simulating execution."
                  : executionSignatures.length < matchingInspection.threshold
                    ? "Collect the current owner quorum before simulating execution."
                    : collectingApprovals || pending !== undefined
                      ? "Finish the current action first."
                      : undefined));

  const exactRetainedScope =
    view === "overview" && accountSection === "transactions" && transactionHash && safe
      ? { chainId: safe.chainId, safe: safe.safe, hash: transactionHash }
      : undefined;
  const exactRetainedKey = exactRetainedScope
    ? `${activityScope(exactRetainedScope)}:${exactRetainedScope.hash}`
    : undefined;
  const localExactTransaction =
    exactRetainedScope &&
    [
      ...activityAccounts
        .filter((account) => activityScope(account) === activityScope(exactRetainedScope))
        .flatMap(activityPages),
      ...(activityTransientPages?.filter(
        (page) => activityScope(page) === activityScope(exactRetainedScope),
      ) ?? []),
    ].some((page) => page.rows.some((row) => row.proposal.safeTxHash === exactRetainedScope.hash));
  const retainedFirst = Boolean(
    exactRetainedKey &&
    api.retainedImportsAvailable() &&
    !localExactTransaction &&
    (retainedLookup?.key !== exactRetainedKey || retainedLookup.status !== "unavailable"),
  );
  const retainedEvidence =
    retainedFirst &&
    retainedLookup &&
    retainedLookup.key === exactRetainedKey &&
    retainedLookup.status === "ready"
      ? retainedLookup.evidence
      : undefined;
  const retainedAnalysis = useMemo(
    () => (retainedEvidence ? analyzeTransaction(retainedEvidence.proposal) : undefined),
    [retainedEvidence],
  );
  const retainedSummary = useMemo(
    () =>
      retainedAnalysis
        ? summarizeTransactionAnalysis(retainedAnalysis, {
            nativeCurrency: chains.find(
              (chain) => chain.chainId === retainedAnalysis.proposal.chainId,
            ),
          })
        : undefined,
    [retainedAnalysis, chains],
  );

  useEffect(() => {
    if (
      !exactRetainedScope ||
      !exactRetainedKey ||
      !api.retainedImportsAvailable() ||
      localExactTransaction ||
      busy
    )
      return;
    if (retainedLookupRef.current?.key === exactRetainedKey) return;
    const scope = exactRetainedScope;
    const bookmarks = loadSavedSafes();
    const stored = loadSafeActivity();
    let lookup: RetainedLookup = {
      key: exactRetainedKey,
      scope,
      wasSaved: bookmarks.safes.some((entry) => activityScope(entry) === activityScope(scope)),
      status: "loading",
    };
    if (
      !foreground ||
      bookmarks.warning ||
      stored.warning ||
      !safeActivityScopeState(stored, scope).automatic
    ) {
      rememberRetainedLookup({ ...lookup, status: "blocked" });
      return;
    }
    rememberRetainedLookup(lookup);
    const control = new AbortController();
    retainedControl.current = control;
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(5000)]);
    void (async () => {
      const fence = await captureSafeActivityFence(scope, { signal });
      if (retainedLookupRef.current !== lookup) return;
      // A queued lock must not adopt a newer clear/reset as this request's starting context.
      if (
        fence.generation !== stored.generation ||
        fence.scopeEpoch !== safeActivityScopeState(stored, scope).epoch
      ) {
        rememberRetainedLookup({ ...lookup, status: "blocked" });
        return;
      }
      lookup = { ...lookup, fence };
      rememberRetainedLookup(lookup);
      const evidence = await api.retainedTransaction(scope, signal);
      await checkSafeActivityFence(scope, fence, { signal });
      signal.throwIfAborted();
      const currentBookmarks = loadSavedSafes();
      if (
        currentBookmarks.warning ||
        (lookup.wasSaved &&
          !currentBookmarks.safes.some((entry) => activityScope(entry) === activityScope(scope)))
      )
        throw new AppError("This Safe's bookmark changed.");
      if (retainedLookupRef.current === lookup)
        rememberRetainedLookup({ ...lookup, status: "ready", evidence });
    })().catch(() => {
      if (retainedLookupRef.current === lookup)
        rememberRetainedLookup({ ...lookup, status: "unavailable" });
    });
    return () => control.abort();
  }, [exactRetainedKey, Boolean(localExactTransaction), foreground, busy, rememberRetainedLookup]);

  useEffect(() => {
    if (
      !["overview", "home", "manage", "discover"].includes(view) ||
      (view === "overview" && incomingReference !== undefined) ||
      !foreground ||
      busy ||
      walletBusy ||
      activityBusy ||
      activityProtected ||
      activityUnreadable ||
      retainedFirst ||
      sessionBookmarks.current
    )
      return;
    const bookmarks = loadSavedSafes();
    if (bookmarks.warning) return;
    try {
      if (
        safe &&
        view === "overview" &&
        bookmarks.safes.some((entry) => activityScope(entry) === activityScope(safe))
      )
        activityAutomation.enqueueInitial([safe], loadSafeActivity());
      if (visibleQueueControl.current) return;
      const tasks = activityAutomation.take();
      if (tasks.length)
        void runActivityBatch(
          tasks.map((task) => task.query),
          tasks,
        );
    } catch (failure) {
      setActivityMessage(
        failure instanceof AppError
          ? failure.message
          : "Transaction import is unavailable. Saved Safes are unchanged.",
      );
    }
  }, [
    safe?.chainId,
    safe?.safe,
    view,
    incomingReference,
    foreground,
    busy,
    walletBusy,
    activityBusy,
    activityProtected,
    activityUnreadable,
    activityQueue,
    retainedFirst,
  ]);
  useEffect(() => {
    if (
      !safe ||
      view !== "overview" ||
      !foreground ||
      busy ||
      walletBusy ||
      activityBusy ||
      activityControl.current ||
      activityProtected ||
      activityUnreadable ||
      sessionBookmarks.current ||
      walletChoice !== undefined ||
      newTransactionOpen ||
      receiveOpen ||
      safePickerOpen ||
      !(
        accountSection === "overview" ||
        (accountSection === "transactions" && !transactionHash && !incomingReference)
      )
    )
      return;
    const lifetime = new AbortController();
    const selectedScopeRevision = scopeRevision.current;
    const refresh = async () => {
      if (lifetime.signal.aborted || visibleQueueControl.current) return;
      const control = new AbortController();
      const caller = AbortSignal.any([lifetime.signal, control.signal]);
      const deadline = AbortSignal.timeout(30000);
      const signal = AbortSignal.any([caller, deadline]);
      visibleQueueControl.current = control;
      let observed = false;
      let nonceFloor: string | undefined;
      const note = (text: string) => setActivityRefreshNote({ scope: activityScope(safe), text });
      try {
        const cycleFence = await captureSafeActivityFence(safe, { signal });
        const observe = async (operationSignal: AbortSignal) => {
          if (observed) return nonceFloor;
          observed = true;
          let current: SafeStateSnapshot;
          try {
            current = await api.safe(safe.chainId, safe.safe, operationSignal);
          } catch {
            operationSignal.throwIfAborted();
            note(
              "Current Safe state could not be refreshed. The last checked nonce is still shown.",
            );
            return;
          }
          operationSignal.throwIfAborted();
          await checkSafeActivityFence(safe, cycleFence, { signal: operationSignal });
          if (
            selectedScopeRevision !== scopeRevision.current ||
            !acceptsActivityState(safeDisplayRef.current, current)
          )
            throw new AppError(
              "The Safe observation no longer matches the displayed account state.",
            );
          safeDisplayRef.current = current;
          setSafe(current);
          setActivityRefreshNote(undefined);
          nonceFloor = api.backgroundImportsAvailable() ? current.nonce : undefined;
          return nonceFloor;
        };
        // One selected account only; shared page locks and admission serialize source work.
        await (["pending", "history"] as const).reduce<Promise<boolean>>(async (previous, kind) => {
          if (!(await previous)) return false;
          signal.throwIfAborted();
          await checkSafeActivityFence(safe, cycleFence, { signal });
          const previewAccount = activityAccountsRef.current.find(
            (account) => activityScope(account) === activityScope(safe),
          );
          const previewPage = activityPage(
            { accounts: previewAccount ? [previewAccount] : [] },
            safe,
            kind,
          );
          const outcome = await visibleQueueRefresh.run(safe, {
            signal: caller,
            deadline,
            kind,
            recurrent: true,
            initialFailure: (query, fence) => activityAutomation.hasInitialFailure(query, fence),
            loadedPending: accountSection === "transactions" && transactionKind !== "history",
            onAdmitted: observe,
            known: kind === "pending" ? api.knownPendingPage : async () => undefined,
            acquire: (scope, operationSignal, floor, anchors, originalCaller, pendingPageLimit) =>
              api.refreshActivityPages(
                scope,
                operationSignal,
                kind,
                floor,
                anchors,
                originalCaller,
                pendingPageLimit,
              ),
          });
          if (
            outcome?.kind === "page" &&
            outcome.result.downloadOnly &&
            outcome.result.recoveryFence
          ) {
            const recovery = outcome.result.recoveryFence;
            const current = loadSafeActivity();
            const saved = loadSavedSafes();
            const state = safeActivityScopeState(current, safe);
            if (
              caller.aborted ||
              !deadline.aborted ||
              !(deadline.reason instanceof DOMException) ||
              deadline.reason.name !== "TimeoutError" ||
              visibleQueueControl.current !== control ||
              selectedScopeRevision !== scopeRevision.current ||
              !recovery ||
              current.warning ||
              saved.warning ||
              current.generation !== recovery.generation ||
              state.epoch !== recovery.scopeEpoch ||
              !state.automatic ||
              !saved.safes.some((item) => activityScope(item) === activityScope(safe)) ||
              activityRefreshFence(current, safe, kind) !== recovery.refreshFence
            )
              return false;
            // Download-only evidence never replaces newer accounts or enters Review.
            rememberActivityRetention(outcome.result.transientPages, true, true);
            setActivityWarning(outcome.result.warning);
            return false;
          }
          if (signal.aborted || visibleQueueControl.current !== control) return false;
          if (!outcome) return true;
          if (outcome.kind === "failure") {
            setActivityRefreshCheck({ kind, at: outcome.failure.checkedAt });
            if (kind === "history") return true;
            const { failure } = outcome;
            if (
              !previewPage ||
              activityAccountsRef.current.find(
                (account) => activityScope(account) === activityScope(safe),
              ) !== previewAccount ||
              activityRefreshFence(
                { accounts: previewAccount ? [previewAccount] : [] },
                safe,
                kind,
              ) !== failure.baseFence
            )
              return true;
            setPendingPreviewFailure({
              chainId: failure.chainId,
              safe: failure.safe,
              generation: failure.generation,
              scopeEpoch: failure.scopeEpoch,
              checkedAt: failure.checkedAt,
              outcome: failure.outcome,
              page: previewPage,
            });
            return true;
          }
          const { result } = outcome;
          if (result.discarded) return false;
          if (kind === "pending") setPendingPreviewFailure(undefined);
          rememberActivityAccounts(result.accounts);
          rememberActivityRetention(
            result.transientPages,
            result.warning !== undefined &&
              result.transientPages?.some(
                (page) =>
                  page.status === "ok" &&
                  (page.rows.length > 0 ||
                    page.kind === "history" ||
                    page.nonceFloor !== undefined),
              ) === true,
            result.downloadOnly === true,
          );
          if (result.warning) setActivityWarning(result.warning);
          if (result.warning || result.transientPages) return false;
          return true;
        }, Promise.resolve(true));
      } catch (failure: unknown) {
        if (
          signal.aborted ||
          visibleQueueControl.current !== control ||
          (failure instanceof ActivityStorageError && failure.kind === "generation")
        )
          return;
        note(
          "Automatic refresh did not finish. Source pages retain their individual observation times.",
        );
      } finally {
        if (visibleQueueControl.current === control) visibleQueueControl.current = undefined;
      }
    };
    watchVisibleActivity(refresh, lifetime.signal, window);
    return () => lifetime.abort();
  }, [
    safe?.chainId,
    safe?.safe,
    view,
    accountSection,
    transactionKind,
    transactionHash,
    foreground,
    busy,
    walletBusy,
    activityBusy,
    activityProtected,
    activityUnreadable,
    walletChoice,
    newTransactionOpen,
    receiveOpen,
    safePickerOpen,
    visibleQueueRefresh,
    activityAutomation,
    incomingReference,
  ]);
  const currentActivityStore = useMemo(
    () => loadSafeActivity(),
    [activityAccounts, activityQueue, activityUnreadable, savedSafes, activityRefreshCheck],
  );
  useEffect(() => {
    if (sendAgainPrefill && !hasCurrentSendAgainSource(sendAgainPrefill)) {
      setSendAgainPrefill(undefined);
      if (view === "send") {
        invalidate(true);
        clearProposal();
        setInspection(undefined);
        setSendToken(undefined);
        setDraft(initialDraft);
        setSendError(
          "This History snapshot changed. Return to History and choose the current record.",
        );
      }
    }
  }, [activityAccounts, activityTransient, currentActivityStore, sendAgainPrefill, view]);
  const knownTokenSnapshots = useMemo(
    () =>
      Object.values(tokenResults).flatMap((result) =>
        "snapshot" in result &&
        result.snapshot.chainId === safe?.chainId &&
        result.snapshot.safe === safe.safe
          ? [result.snapshot]
          : [],
      ),
    [
      tokenReadCache,
      tokenResults,
      safe?.chainId,
      safe?.safe,
      accountSection,
      balanceRevision,
      view,
    ],
  );
  const sendAssets = [
    ...new Map(
      [...knownTokenSnapshots, ...(sendToken ? [sendToken] : [])]
        .filter((token) => token.balance !== null && token.decimals !== null)
        .map((token) => [token.token, token]),
    ).values(),
  ];
  const currentActivityAccount = safe
    ? activityAccounts.find((account) => activityScope(account) === activityScope(safe))
    : undefined;
  const tokenGeneration = `${currentActivityStore.generation}:${safe ? safeActivityScopeState(currentActivityStore, safe)?.epoch : ""}`;
  const queueTokenTargets = useMemo(
    () => new QueueTokenTargets(),
    [safe?.chainId, safe?.safe, tokenGeneration],
  );
  const transactionTokens = useMemo(
    () =>
      safe &&
      foreground &&
      view === "overview" &&
      accountSection === "transactions" &&
      !incomingReference &&
      !busy &&
      !walletBusy &&
      !activityProtected &&
      !activityUnreadable &&
      !retainedFirst &&
      queueMetadataBlocked !== `${activityScope(safe)}:${tokenGeneration}`
        ? queueTokenTargets.select({
            scope: safe,
            account: currentActivityAccount,
            transient: activityTransient,
            kind: transactionKind,
            hash: transactionHash,
          })
        : [],
    [
      queueTokenTargets,
      queueMetadataBlocked,
      tokenGeneration,
      safe?.chainId,
      safe?.safe,
      foreground,
      view,
      accountSection,
      busy,
      walletBusy,
      activityProtected,
      activityUnreadable,
      retainedFirst,
      currentActivityAccount,
      activityTransient,
      transactionKind,
      transactionHash,
      incomingReference,
    ],
  );
  // The existing reader owns these eligible queued/in-flight targets. Settled
  // failures remain cache entries and must never be presented as loading.
  const pendingTokenReads =
    safe && tokenReadCache.scope === activityScope(safe)
      ? transactionTokens.filter((entry) => tokenReadCache.results[entry.token] === undefined)
      : [];
  const currentPendingWindow = safe ? pendingActivityWindow(currentActivityStore, safe) : [];
  const importedPendingCount = currentActivityAccount
    ? safeActivityRows(currentActivityAccount).filter((item) =>
        isActivePending(item, safe?.nonce, currentPendingWindow),
      ).length
    : 0;
  const currentActivityState = safe
    ? safeActivityScopeState(currentActivityStore, safe)
    : undefined;
  useEffect(() => {
    setPendingPreviewFailure((failure) =>
      failure &&
      safe &&
      failure.chainId === safe.chainId &&
      failure.safe === safe.safe &&
      failure.generation === currentActivityStore.generation &&
      failure.scopeEpoch === currentActivityState?.epoch &&
      activityPages(currentActivityAccount).includes(failure.page)
        ? failure
        : undefined,
    );
  }, [
    safe?.chainId,
    safe?.safe,
    currentActivityAccount,
    currentActivityStore.generation,
    currentActivityState?.epoch,
  ]);
  const automaticActivityOffsets: Partial<Record<SafeImportQuery["kind"], number>> = {};
  if (safe && foreground && !activityBusy && !activityProtected)
    for (const kind of ["pending", "history"] as const) {
      const query = automaticContinuationQuery(
        safe,
        kind,
        currentActivityAccount,
        currentActivityStore,
      );
      if (
        query &&
        !activityAutomation.wasAttempted(query, {
          generation: currentActivityStore.generation ?? "legacy",
          scopeEpoch: currentActivityState?.epoch ?? "legacy",
        })
      )
        automaticActivityOffsets[kind] = query.offset;
    }

  const submissionKey =
    submission?.record.status === "submitted"
      ? `${submission.record.chainId}:${submission.record.safe}:${submission.record.transactionHash}`
      : undefined;
  const preparationKey =
    proposal && wallet && matchingInspection
      ? JSON.stringify([
          scopeRevision.current,
          proposal.safeTxHash,
          wallet.account,
          wallet.chainId,
          matchingInspection.nonce,
          matchingInspection.threshold,
          [...matchingInspection.owners].sort(),
          executionSignatures.map((entry) => `${entry.owner}:${entry.signature}`).sort(),
        ])
      : undefined;
  executionAutomationCallbacks.current = {
    prepare: (signal, isCurrent) => simulateExecution({ signal, isCurrent }),
    check: (key, signal, isCurrent) => checkSubmission({ key, signal, isCurrent }),
    verified: (key) => {
      const current = submissionRef.current;
      if (
        current?.record.status !== "submitted" ||
        key !==
          `${current.record.chainId}:${current.record.safe}:${current.record.transactionHash}` ||
        current.status !== "included" ||
        !safe ||
        safe.chainId !== current.record.chainId ||
        safe.safe !== current.record.safe
      )
        return;
      assetsObservedAt.current = performance.now();
      setBalanceRevision((value) => value + 1);
    },
  };
  useEffect(() => {
    preparationAutomation.update(
      preparationKey && provider
        ? {
            key: preparationKey,
            provider,
            ready: view === "review" && executionBlocked === undefined,
            blocked: busy || (walletBusy && !automaticPreparationActive.current),
            foreground: foreground && document.visibilityState !== "hidden",
            prepared: executionPlan !== undefined,
          }
        : undefined,
    );
    submissionMonitor.update(
      submissionKey && submission?.plan
        ? {
            key: submissionKey,
            status: submission.status,
            foreground: foreground && document.visibilityState !== "hidden",
            blocked: walletBusy || busy,
          }
        : undefined,
    );
  });
  useEffect(() => {
    if (
      !foreground ||
      view !== "overview" ||
      !safe ||
      performance.now() - assetsObservedAt.current < 60_000
    )
      return;
    assetsObservedAt.current = performance.now();
    setBalanceRevision((value) => value + 1);
  }, [foreground, view, safe?.chainId, safe?.safe]);

  const activeBookmark = savedSafes.find((saved) => saved.id === activeId);
  const accountName = activeBookmark?.name ?? (safeName || "Safe account");
  const home = view === "home";
  const homeSafeTerm = homeSafeQuery.trim().toLowerCase();
  const homeSafeMatches = savedSafes.filter((saved) => {
    const network =
      chains.find((chain) => chain.chainId === saved.chainId)?.name ?? `Chain ${saved.chainId}`;
    return (
      saved.name.toLowerCase().includes(homeSafeTerm) ||
      network.toLowerCase().includes(homeSafeTerm) ||
      String(saved.chainId).includes(homeSafeTerm) ||
      saved.safe.toLowerCase().includes(homeSafeTerm)
    );
  });
  const homeSafeSearchAvailable =
    savedSafes.length > 1 || homeSafeQuery !== "" || homeSafeSearchOpen;
  const homeSafeSearchVisible = homeSafeSearchOpen || homeSafeQuery !== "";
  function clearHomeSafeSearch() {
    setHomeSafeQuery("");
    if (savedSafes.length > 1) homeSafeSearch.current?.focus();
    else {
      setHomeSafeSearchOpen(false);
      homeSafeHeading.current?.focus();
    }
  }
  function closeHomeSafeSearch() {
    setHomeSafeSearchOpen(false);
    if (savedSafes.length > 1) homeSafeSearchControl.current?.focus();
    else homeSafeHeading.current?.focus();
  }
  const pickerVisible =
    view === "overview" ||
    view === "send" ||
    view === "batch" ||
    view === "contract" ||
    view === "review";
  const displayedAccount = pickerVisible
    ? (accountDisplayScope ?? (safe ? { chainId: safe.chainId, safe: safe.safe } : undefined))
    : undefined;
  const accountSafe =
    safe &&
    displayedAccount &&
    safe.chainId === displayedAccount.chainId &&
    safe.safe === displayedAccount.safe
      ? safe
      : undefined;
  const accountSnapshotStale = accountSafe !== undefined && staleSafeSnapshot === accountSafe;
  const compactReviewIdentity = Boolean(
    view === "review" &&
    !routeInvalid &&
    proposal &&
    proposalSource === "compose" &&
    builderReview?.hash !== proposal.safeTxHash &&
    matchingInspection &&
    accountSafe &&
    !accountSnapshotStale &&
    pending !== "safe" &&
    pending !== "inspection" &&
    accountSafe.chainId === proposal.chainId &&
    accountSafe.safe === proposal.safe &&
    selectedChain?.chainId === proposal.chainId,
  );
  const accountNameControl = (
    <>
      <span className="safe-picker-desktop-name">{accountName}</span>
      <button
        type="button"
        className="safe-picker-mobile-trigger"
        data-testid="safe-picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={safePickerOpen}
        onClick={(event) => {
          event.currentTarget.focus();
          openSafePicker();
        }}
      >
        <span>{accountName}</span>
        <span className="safe-picker-chevron" aria-hidden="true">
          <Icon name="chevronDown" />
        </span>
      </button>
    </>
  );
  const transactionAnalysis = useMemo(
    () => (proposal ? analyzeTransaction(proposal) : undefined),
    [proposal],
  );
  const observedTokenAmount = useMemo(
    () =>
      transactionAnalysis
        ? observedTokenTransferAmount(transactionAnalysis, knownTokenSnapshots)
        : undefined,
    [transactionAnalysis, knownTokenSnapshots],
  );
  const explanation = transactionAnalysis?.explanation;
  const intentAnalysis = transactionAnalysis?.intents;
  const nestedReview = useReviewNestedEvidence({
    active:
      view === "review" &&
      foreground &&
      !busy &&
      !walletBusy &&
      walletChoice === undefined &&
      !newTransactionOpen &&
      !receiveOpen &&
      !safePickerOpen &&
      !reviewExit &&
      !activityUnreadable &&
      nativeBatchReview?.hash !== proposal?.safeTxHash,
    proposal: transactionAnalysis?.proposal,
    generation: `${currentActivityStore.generation}:${proposal ? safeActivityScopeState(currentActivityStore, proposal)?.epoch : ""}`,
  });
  const administrativeIntent = isAdministrativeIntentKind(intentAnalysis?.actions[0]?.kind);
  const embeddedBatchOverview =
    intentAnalysis?.actions[0]?.kind === "batch" &&
    explanation?.root.children !== undefined &&
    nativeBatchReview?.hash !== proposal?.safeTxHash &&
    tokenReview?.hash !== proposal?.safeTxHash;

  const disconnectedOwnerApproval = !wallet && !signature;
  const ownerPanel = proposal ? (
    <details
      key="owner-approval"
      className="disclosure owner-approval-disclosure"
      data-testid="owner-approval-disclosure"
      data-optional={quorumCollected}
      open={
        !quorumCollected ||
        (ownerDisclosure?.hash === proposal.safeTxHash ? ownerDisclosure.open : !quorumCollected)
      }
      onToggle={(event) =>
        setOwnerDisclosure({ hash: proposal.safeTxHash, open: event.currentTarget.open })
      }
    >
      <summary>
        {signature ? "Recorded owner approval" : "Add another owner approval (optional)"}
      </summary>
      <section
        className="owner-approval"
        data-empty-disconnected={disconnectedOwnerApproval || undefined}
        aria-label={disconnectedOwnerApproval ? "Owner approval" : undefined}
        aria-labelledby={disconnectedOwnerApproval ? undefined : "owner-approval-heading"}
        data-testid="owner-approval"
      >
        {!disconnectedOwnerApproval && (
          <>
            <div className="owner-approval-heading">
              <div>
                <p className="eyebrow">OWNER APPROVAL</p>
                <h2 id="owner-approval-heading">Your approval</h2>
              </div>
              {signature && <span className="quiet-badge">Signed by {short(signature.owner)}</span>}
            </div>
            <div className="wallet-status">
              <span className={`connection-dot${wallet ? " connected" : ""}`} />
              <span>{wallet ? short(wallet.account) : "No wallet connected"}</span>
            </div>
          </>
        )}
        {walletWrongChain && <p className="inline-error">Your wallet is on another network.</p>}
        {walletNotOwner && (
          <p className="inline-error">
            This wallet can pay network fees, but cannot approve as an owner.
          </p>
        )}
        {walletBusy && pending === undefined && (
          <p className="field-note">
            A previous wallet request is still open. Finish or reject it before starting another.
          </p>
        )}
        {walletApprovalCollected && (
          <p className="field-note" data-testid="connected-approval">
            An approval from this wallet is already in the collection.
          </p>
        )}
        {matchingInspection && approvalNonceRelation === "queued" && (
          <p className="field-note" data-testid="queued-approval-assumption">
            Queued transaction: proposal nonce {proposal.transaction.nonce}; Safe currently{" "}
            {matchingInspection.nonce}. Earlier transactions are not applied to this review and may
            change owners or threshold.
          </p>
        )}
        <div className="owner-approval-buttons">
          {!wallet && (
            <button
              className="button button-dark full-width"
              type="button"
              onClick={(event) => {
                event.currentTarget.focus();
                connectWallet();
              }}
              disabled={walletBusy || busy}
            >
              Connect wallet
            </button>
          )}
          {wallet && !signature && (
            <button
              className={`button ${wallet ? "button-dark" : "button-light"} full-width`}
              data-testid="sign-proposal"
              type="button"
              disabled={signBlocked || walletApprovalCollected}
              onClick={() => void sign()}
            >
              {approvalNonceRelation === "queued"
                ? "Approve queued transaction"
                : "Approve in wallet"}{" "}
              <span>
                <Icon name="arrowUpRight" />
              </span>
            </button>
          )}
        </div>
        {wallet && (
          <p className="field-note">
            Approval signs the exact fields shown here. It does not send funds or execute this
            transaction.
          </p>
        )}
      </section>
    </details>
  ) : null;
  const publications = usePublicationWorkspace({
    account:
      safe && (view === "overview" || view === "review")
        ? { chainId: safe.chainId, safe: safe.safe }
        : undefined,
    proposal,
    signature,
    wallet,
    provider,
    busy: busy || walletBusy,
    active: view === "overview" && accountSection === "transactions" && foreground,
    foreground,
    transactionHash,
    revision,
    walletRequestOpen,
    setWalletBusy,
    onOpenEvidence: importTransactionText,
  });

  const recoveryPanel = proposal ? (
    recoveredEvidence?.hash === proposal.safeTxHash ? (
      <RecoveryEvidence
        key="recovery-evidence"
        proposalHash={proposal.safeTxHash}
        recovery={recoveredEvidence.recovery}
      />
    ) : null
  ) : null;
  const reviewReadiness =
    proposal && matchingInspection
      ? approvalNonceRelation === "queued"
        ? `Owner set checked at block ${matchingInspection.blockNumber}. Proposal nonce ${proposal.transaction.nonce} is queued behind current Safe nonce ${matchingInspection.nonce}.`
        : approvalNonceRelation === "stale"
          ? `Owner set checked at block ${matchingInspection.blockNumber}. Proposal nonce ${proposal.transaction.nonce} has been consumed; the Safe is at nonce ${matchingInspection.nonce}.`
          : !matchingInspection.nonceMatches
            ? `Owner set checked at block ${matchingInspection.blockNumber}. The account check reports inconsistent nonce evidence; refresh before execution.`
            : `Current owners checked at block ${matchingInspection.blockNumber}.`
      : "Current owner approvals are not checked. Refresh the account check.";
  const accountCheckNeedsAttention =
    !governancePolicyChanged &&
    (!matchingInspection ||
      (approvalNonceRelation === "current" && !matchingInspection.nonceMatches));
  const collectionPanel = proposal ? (
    <ApprovalCollection
      key={proposal.safeTxHash}
      proposal={proposal}
      inspection={governancePolicyChanged ? undefined : inspection}
      ownSignature={signature}
      connectedOwner={wallet?.account}
      entries={peerEntries}
      onEntriesChange={changeApprovals}
      disabled={pending !== undefined || walletBusy}
      onBusyChange={setCollectingApprovals}
      onExport={recordApprovalExport}
      compact
    />
  ) : null;
  const executionPanel = proposal ? (
    <ExecutionActions
      key="execution-actions"
      phase={executionPhase}
      automatic
      compact
      disabledReason={executionBlocked}
      error={executionError}
      sender={wallet?.account}
      ownerInSnapshot={
        wallet && matchingInspection
          ? matchingInspection.owners.includes(wallet.account)
          : undefined
      }
      onConnectWallet={
        quorumCollected &&
        !governancePolicyChanged &&
        !submission &&
        !browserExecutionPolicyReason(proposal)
          ? connectWallet
          : undefined
      }
      simulation={
        executionPlan
          ? {
              blockNumber: executionPlan.simulation.state.blockNumber,
              blockHash: executionPlan.simulation.blockHash,
              gas: executionPlan.simulation.gas,
              gasPrice: executionPlan.simulation.gasPrice,
              sender: executionPlan.simulation.sender,
            }
          : undefined
      }
      canExecute={executionPlan !== undefined && executionBlocked === undefined}
      busy={busy || walletBusy}
      deferred={
        !quorumCollected &&
        executionNonceReason === undefined &&
        !governancePolicyChanged &&
        !submission &&
        !browserExecutionPolicyReason(proposal) &&
        !walletWrongChain
      }
      onSimulate={() => void simulateExecution()}
      onExecute={() => void executeTransaction()}
    />
  ) : null;

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="app-header">
        <a className="brand" href="/" aria-label="Safu home">
          <img src="/favicon.svg" alt="" width="28" height="28" />
          safu<span>.</span>
        </a>
        <span className="header-label">YOUR SAFE ACCOUNTS</span>
        <a className="header-about" href="https://safu.biz/security/">
          Security <Icon name="arrowUpRight" />
        </a>
        <button
          className="theme-toggle"
          type="button"
          aria-label={`Use ${theme === "dark" ? "light" : "dark"} theme`}
          title={`Use ${theme === "dark" ? "light" : "dark"} theme`}
          onClick={() => {
            const next = theme === "dark" ? "light" : "dark";
            selectTheme(next);
            setTheme(next);
          }}
        >
          <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
        </button>
        <button
          className="wallet-button"
          type="button"
          data-testid={displayedAccount ? "connect-wallet" : "discover-wallet"}
          aria-haspopup="dialog"
          aria-expanded={walletChoice !== undefined}
          aria-label={
            wallet
              ? `Change wallet: ${displayWallet?.name ?? "Wallet"} ${short(wallet.account)}, ${wallet.account}`
              : !displayedAccount && importOwner
                ? `${displayWallet?.name ?? "Wallet"} ${short(importOwner.account)}, connected for finding Safes: ${importOwner.account}`
                : undefined
          }
          onClick={(event) => {
            event.currentTarget.focus();
            if (accountSafe) openWalletChooser("safe");
            else if (!displayedAccount) openWalletChooser("import");
          }}
          disabled={
            selectedWallet
              ? walletChoiceBlocked || (displayedAccount !== undefined && accountSafe === undefined)
              : walletBusy ||
                busy ||
                (displayedAccount !== undefined && accountSafe === undefined) ||
                (!displayedAccount && chainsLoading)
          }
        >
          {displayedAccount && (
            <span className={`connection-dot${wallet && accountSafe ? " connected" : ""}`} />
          )}
          {displayWallet ? (
            <span className="wallet-choice-identity">
              <span
                className="wallet-choice-trigger-name"
                data-testid="selected-wallet"
                title={displayWallet.name}
              >
                {displayWallet.name}
              </span>
              <span className="wallet-choice-account">
                {wallet
                  ? short(wallet.account)
                  : !displayedAccount && importOwner
                    ? short(importOwner.account)
                    : "Connect wallet"}
              </span>
            </span>
          ) : (
            "Connect wallet"
          )}
          {selectedWallet && <Icon name="chevronDown" size={14} />}
        </button>
      </header>
      {walletChoice && (
        <WalletChooser
          {...walletDiscovery}
          selected={selectedWallet?.id}
          busy={walletBusy}
          onSelect={chooseWallet}
          onClose={() => setWalletChoice(undefined)}
          onRefresh={() => discovery.current?.request()}
        />
      )}
      {safePickerOpen && pickerVisible && (
        <SafePicker
          safes={savedSafes}
          chains={chains}
          currentChainId={Number(chainId)}
          currentSafe={address}
          pendingId={safePickerPendingId}
          warning={safePickerWarning}
          onSelect={(id) => chooseSavedSafe(id)}
          onConfirm={(id) => chooseSavedSafe(id, true)}
          onClose={closeSafePicker}
        />
      )}
      {reviewExit && view === "review" && proposal?.safeTxHash === reviewExit.hash && (
        <ReviewExitDialog
          onStay={() => {
            navigation.stay();
            setReviewExit(undefined);
          }}
          onLeave={() => {
            if (reviewExit.revision === revision.current) performReviewExit(reviewExit.intent);
            else setReviewExit(undefined);
          }}
        />
      )}
      {newTransactionOpen && accountSafe && (view === "overview" || view === "batch") && (
        <NewTransactionDialog
          accountName={accountName}
          onChoose={chooseTransaction}
          onClose={() => setNewTransactionOpen(false)}
        />
      )}
      {receiveOpen && accountSafe && selectedChain && view === "overview" && (
        <ReceiveDialog
          key={`${accountSafe.chainId}:${accountSafe.safe}`}
          name={accountName}
          safe={accountSafe.safe}
          chainId={accountSafe.chainId}
          networkName={selectedChain.name}
          onCopy={async () => {
            await navigator.clipboard.writeText(accountSafe.safe);
            return true;
          }}
          onClose={() => setReceiveOpen(false)}
        />
      )}
      {copyNotice && (
        <div className="copy-notice" role="status">
          {copyNotice}
        </div>
      )}
      <div className="app-shell">
        <aside className="sidebar">
          <button
            className={`sidebar-home${home ? " selected" : ""}`}
            type="button"
            data-testid="account-home"
            onClick={(event) => {
              event.currentTarget.focus();
              requestReviewExit({ kind: "home" });
            }}
          >
            <span aria-hidden="true">
              <Icon name="grid" />
            </span>
            Your Safes <span>{savedSafes.length}</span>
          </button>
          {displayedAccount && (
            <>
              <button
                className="sidebar-account-selector"
                type="button"
                data-testid="account-switcher"
                aria-haspopup="dialog"
                aria-expanded={safePickerOpen}
                onClick={(event) => {
                  event.currentTarget.focus();
                  openSafePicker();
                }}
              >
                <AccountIcon
                  className="safe-icon small"
                  chainId={displayedAccount.chainId}
                  safe={displayedAccount.safe}
                />
                <span>
                  <strong>{accountName}</strong>
                  <small>{selectedChain?.name ?? `Chain ${displayedAccount.chainId}`}</small>
                </span>
                <Icon name="chevronDown" />
              </button>
              <nav className="account-navigation" aria-label="Safe account">
                {accountSections.map((section) => (
                  <a
                    key={section.id}
                    href={buildRoute(safeRoute(displayedAccount, section.id, transactionKind))}
                    data-testid={`account-${section.id}-nav`}
                    aria-current={
                      view === "overview" && accountSection === section.id ? "page" : undefined
                    }
                    aria-disabled={accountSafe === undefined}
                    onClick={(event) => {
                      if (!accountSafe) {
                        event.preventDefault();
                        return;
                      }
                      accountLink(event, () => showAccountSection(section.id));
                    }}
                  >
                    <Icon name={section.icon} size={19} />
                    <span>{section.label}</span>
                    {section.id === "transactions" && importedPendingCount > 0 && (
                      <small className="account-nav-count" title="Queued transactions">
                        {importedPendingCount}
                      </small>
                    )}
                  </a>
                ))}
              </nav>
            </>
          )}
          <p className="sidebar-caption">SAVED IN THIS BROWSER</p>
          <nav aria-label="Saved Safes">
            {savedSafes.map((saved) => (
              <button
                key={saved.id}
                type="button"
                className={`sidebar-safe${activeId === saved.id && !home && view !== "manage" ? " selected" : ""}`}
                onClick={(event) => {
                  event.currentTarget.focus();
                  selectSavedSafe(saved.id);
                }}
                disabled={chainsLoading}
                aria-label={`Open ${saved.name}`}
              >
                <AccountIcon
                  className="safe-icon small"
                  chainId={saved.chainId}
                  safe={saved.safe}
                />
                <span>
                  <strong>{saved.name}</strong>
                  <small>
                    {chains.find((chain) => chain.chainId === saved.chainId)?.name ??
                      `Chain ${saved.chainId}`}
                  </small>
                </span>
              </button>
            ))}
          </nav>
          <button
            className="add-sidebar"
            data-testid="add-another-safe"
            type="button"
            onClick={(event) => {
              event.currentTarget.focus();
              requestReviewExit({ kind: "add" });
            }}
          >
            Import existing Safe
          </button>
          <button
            className={`manage-sidebar${view === "manage" ? " selected" : ""}`}
            data-testid="manage-safes-nav"
            type="button"
            onClick={(event) => {
              event.currentTarget.focus();
              requestReviewExit({ kind: "manage" });
            }}
          >
            Manage Safes
          </button>
          <div className="sidebar-bottom">
            <span className="privacy-mark" aria-hidden="true">
              <Icon name="device" />
            </span>
            <p>Your saved account list stays in this browser. Your Safe stays onchain.</p>
            <a href="https://safu.biz/">
              About Safu <Icon name="arrowUpRight" />
            </a>
          </div>
        </aside>
        <main
          id="main"
          tabIndex={-1}
          ref={mainElement}
          className={`main-content view-${view}${displayedAccount ? " account-workspace" : ""}`}
          data-testid={view === "overview" && accountSafe ? "account-overview" : undefined}
        >
          {routeInvalid && (
            <section className="route-not-found" data-testid="route-not-found">
              <h1>Page not found</h1>
              <p>This link is not a supported Safu account or transaction address.</p>
              <a href="/" onClick={(event) => accountLink(event, goHome)}>
                Your Safes
              </a>
            </section>
          )}
          {!routeInvalid && displayedAccount && (
            <div className="safe-context-bar" data-testid="safe-context">
              <AccountIcon
                className="safe-icon"
                chainId={displayedAccount.chainId}
                safe={displayedAccount.safe}
              />
              <h2>{accountNameControl}</h2>
              <div className="account-meta">
                <span className="safe-context-chain">
                  <ChainLogo chainId={displayedAccount.chainId} />
                  <span>{selectedChain?.name ?? `Chain ${displayedAccount.chainId}`}</span>
                  <span className="safe-context-policy-separator" aria-hidden="true">
                    ·
                  </span>
                </span>
                <button
                  type="button"
                  className="address-copy"
                  title={displayedAccount.safe}
                  onClick={() => void copyValue(displayedAccount.safe)}
                  aria-label={`Copy Safe address ${short(displayedAccount.safe)}. Full address ${displayedAccount.safe}`}
                >
                  <code>{short(displayedAccount.safe)}</code>
                  <Icon name="copy" />
                </button>
                <div className="safe-context-policy">
                  <span className="safe-context-policy-separator" aria-hidden="true">
                    ·
                  </span>
                  {accountSnapshotStale ? (
                    <span className="safe-context-threshold" data-testid="safe-state-stale">
                      Account details need refresh
                    </span>
                  ) : accountSafe ? (
                    <span
                      className="safe-context-threshold"
                      title={`Current account snapshot at block ${accountSafe.blockNumber}`}
                    >
                      Threshold{" "}
                      <code>
                        {accountSafe.threshold}/{accountSafe.owners.length}
                      </code>
                    </span>
                  ) : (
                    <span className="safe-context-threshold">
                      {pending === "safe" || !error ? (
                        <LoadingPlaceholder label="Loading threshold" shape="compact" />
                      ) : (
                        "Threshold unavailable"
                      )}
                    </span>
                  )}
                  {!accountSnapshotStale && (
                    <span className="safe-context-nonce">
                      <span className="safe-context-policy-separator" aria-hidden="true">
                        ·
                      </span>
                      Nonce{" "}
                      <code
                        data-testid={accountSafe ? "safe-nonce" : undefined}
                        title={accountSafe?.nonce}
                      >
                        {accountSafe?.nonce ?? "—"}
                      </code>
                    </span>
                  )}
                </div>
              </div>
              <button
                className="button button-dark new-transaction-trigger"
                type="button"
                aria-label="New transaction"
                title="New transaction"
                data-testid="new-transaction"
                disabled={!accountSafe || busy || walletBusy}
                onClick={(event) => {
                  event.currentTarget.focus();
                  if (view === "overview") setNewTransactionOpen(true);
                  else requestReviewExit({ kind: "new-transaction" });
                }}
              >
                <Icon name="plus" /> <span>New transaction</span>
              </button>
            </div>
          )}
          {(chainsError || error) &&
            !(
              view === "review" &&
              governancePolicyChanged &&
              !chainsError &&
              error === governancePolicyChangedMessage
            ) && (
              <div className="message error-message" role="alert" data-testid="app-error">
                {chainsError ?? error}
              </div>
            )}
          <div
            className={
              view === "review" &&
              !pending &&
              (feedback === reviewedTransactionMessage ||
                (feedback === ownerWalletConnectedMessage &&
                  wallet &&
                  wallet.chainId === proposal?.chainId &&
                  matchingInspection?.nonceMatches === true &&
                  approvalNonceRelation === "current" &&
                  matchingInspection.owners.includes(wallet.account)))
                ? "status-message sr-only"
                : "status-message"
            }
            role="status"
            aria-live="polite"
            data-testid="status-message"
          >
            {pending ? actionLabels[pending] : (feedback ?? "")}
          </div>
          {activityMessage && (
            <div
              className={
                view === "overview" &&
                (accountSection === "overview" ||
                  accountSection === "assets" ||
                  accountSection === "settings" ||
                  accountSection === "contacts" ||
                  (accountSection === "transactions" && !transactionHash && !incomingReference)) &&
                !activityBusy &&
                activityQueue.length === 0 &&
                activityMessage ===
                  "Transaction import checks finished. Each category shows what was available."
                  ? "activity-import-complete"
                  : "message"
              }
              role="status"
              data-testid="activity-import-progress"
            >
              <p>{activityMessage}</p>
              {activityBusy ? (
                <button
                  className="text-button"
                  type="button"
                  data-testid="cancel-activity-import"
                  onClick={() => stopActivity()}
                >
                  Cancel transaction import
                </button>
              ) : (
                activityQueue.length > 0 && (
                  <button
                    className="text-button"
                    type="button"
                    data-testid="continue-activity-import"
                    disabled={busy || walletBusy || activityProtected}
                    onClick={continueActivityImport}
                  >
                    Continue transaction import
                  </button>
                )
              )}
            </div>
          )}
          {activityUnreadable && (
            <ActivityStorageRepair raw={activityUnreadable.raw} onReset={resetActivity} />
          )}
          {activityRecoveryPage && activityProtected && (
            <section
              className="message activity-recovery"
              role="status"
              data-testid="activity-recovery"
            >
              <p>
                {activityWarning} The retained source observations belong to Safe{" "}
                <code>{activityRecoveryPage.safe}</code> on{" "}
                {chains.find((chain) => chain.chainId === activityRecoveryPage.chainId)?.name ??
                  `network ${activityRecoveryPage.chainId}`}
                .
                {activityRetention?.downloadOnly
                  ? " This copy is available for download only; it cannot be opened or saved. New imports remain paused until you request its download, discard this tab's copy or remove that Safe."
                  : " New transaction imports are paused until you request its download or clear that Safe's snapshot or remove that Safe."}
              </p>
              <button
                className="text-button"
                data-testid="download-activity-recovery"
                onClick={() => {
                  if (!activityRecoveryPages) return;
                  try {
                    downloadJson(
                      `safu-source-${activityRecoveryPage.chainId}-${activityRecoveryPage.safe}-${activityRecoveryPage.kind}-${activityRecoveryPage.offset}.json`,
                      activityRecoveryPages.length > 1
                        ? activityRecoveryPages
                        : activityRecoveryPage,
                      0,
                    );
                    activityDownloadRequested(activityRecoveryPages);
                  } catch {
                    setActivityMessage(
                      "Could not start the source snapshot download. The page is still kept in this tab; please try again.",
                    );
                  }
                }}
              >
                Download retained source snapshot
              </button>
              {activityRetention?.downloadOnly && (
                <button
                  className="text-button"
                  data-testid="discard-activity-recovery"
                  onClick={() => {
                    rememberActivityRetention(undefined);
                    setActivityWarning(undefined);
                    setActivityMessage(
                      "The tab-only copy was discarded. Stored snapshots were unchanged.",
                    );
                  }}
                >
                  Discard this tab's retained copy
                </button>
              )}
            </section>
          )}
          {storageWarning && (
            <p className="storage-warning" role="status">
              {storageWarning}
            </p>
          )}
          {submissionWarning && (
            <p className="storage-warning" role="status">
              {submissionWarning}
            </p>
          )}
          {publications.attemptBanner}
          {submission?.record.status === "wallet-pending" && (
            <section
              className="submission-panel submission-unverified"
              data-testid="pending-submission"
              aria-labelledby="pending-submission-heading"
            >
              <p className="eyebrow">WALLET SUBMISSION ATTEMPT</p>
              <h2 id="pending-submission-heading">
                {walletBusy
                  ? "Waiting for your wallet"
                  : "Check your wallet before another attempt"}
              </h2>
              <p className="submission-detail">{submission.message}</p>
              <dl className="submission-context">
                <div>
                  <dt>Network</dt>
                  <dd>
                    {chains.find((chain) => chain.chainId === submission.record.chainId)?.name ??
                      `Chain ${submission.record.chainId}`}
                  </dd>
                </div>
                <div>
                  <dt>Safe account</dt>
                  <dd>
                    <code>{submission.record.safe}</code>
                  </dd>
                </div>
                <div>
                  <dt>Safe transaction hash</dt>
                  <dd>
                    <code>{submission.record.safeTxHash}</code>
                  </dd>
                </div>
                <div>
                  <dt>Network fee payer</dt>
                  <dd>
                    <code>{submission.record.sender}</code>
                  </dd>
                </div>
              </dl>
              <p className="submission-footnote">
                A missing hash does not establish failure. Check your wallet for a submitted
                transaction. This page will not retry automatically.
              </p>
              <div className="submission-actions">
                <button
                  type="button"
                  className="button button-light"
                  data-testid="acknowledge-wallet-attempt"
                  disabled={walletBusy}
                  onClick={acknowledgeSubmission}
                >
                  I checked my wallet; clear this attempt
                </button>
              </div>
            </section>
          )}
          {submission?.record.status === "submitted" && (
            <SubmissionStatus
              chainName={
                chains.find((chain) => chain.chainId === submission.record.chainId)?.name ??
                `Chain ${submission.record.chainId}`
              }
              transactionHash={submission.record.transactionHash}
              safe={submission.record.safe}
              status={submission.status}
              blockNumber={submission.blockNumber}
              message={submission.message}
              checking={checkingSubmission}
              monitoring={foreground && (monitorState === "checking" || monitorState === "waiting")}
              onCheck={() => {
                if (!submissionMonitor.retry())
                  void checkSubmission().catch(() =>
                    setSubmissionWarning(
                      "The status check could not start. Keep the accepted transaction hash and try again.",
                    ),
                  );
              }}
              onAcknowledge={acknowledgeSubmission}
              acknowledgeDisabled={walletBusy || checkingSubmission}
            />
          )}
          {routeInvalid ? null : home ? (
            <section className="home-view" data-testid="home-view">
              <div className="page-heading">
                <div>
                  <p className="eyebrow">ACCOUNTS</p>
                  <div className="home-safe-heading">
                    <h1 tabIndex={-1} ref={homeSafeHeading}>
                      Your Safes
                    </h1>
                    {homeSafeSearchAvailable && (
                      <button
                        className="text-button home-safe-search-toggle"
                        type="button"
                        ref={homeSafeSearchControl}
                        aria-label="Search saved Safes"
                        aria-controls="home-safe-search-panel"
                        aria-expanded={homeSafeSearchVisible}
                        onClick={() => {
                          setHomeSafeSearchOpen(true);
                          requestAnimationFrame(() => homeSafeSearch.current?.focus());
                        }}
                      >
                        Search
                      </button>
                    )}
                  </div>
                </div>
                <div className="page-actions">
                  <button
                    className="button button-light"
                    data-testid="open-transaction-home"
                    type="button"
                    onClick={() => openTransaction("home")}
                  >
                    Open transaction
                  </button>
                  {(savedSafes.length > 0 || storageWarning !== undefined) && (
                    <>
                      <button
                        className="button button-light"
                        data-testid="manage-safes"
                        type="button"
                        onClick={manageSafes}
                      >
                        Manage Safes
                      </button>
                      <button
                        className="button button-dark"
                        data-testid="add-safe"
                        onClick={addSafe}
                      >
                        Import existing Safe
                      </button>
                    </>
                  )}
                </div>
              </div>
              {homeSafeSearchAvailable && (
                <div
                  id="home-safe-search-panel"
                  className="home-safe-search"
                  hidden={!homeSafeSearchVisible}
                >
                  <label htmlFor="home-safe-search">Search saved Safes</label>
                  <div className="home-safe-search-controls">
                    <input
                      id="home-safe-search"
                      ref={homeSafeSearch}
                      type="search"
                      maxLength={128}
                      placeholder="Name, network or address"
                      value={homeSafeQuery}
                      aria-describedby="home-safe-search-help"
                      onChange={(event) => setHomeSafeQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.preventDefault();
                        if (homeSafeQuery !== "") clearHomeSafeSearch();
                        else closeHomeSafeSearch();
                      }}
                    />
                    {homeSafeQuery !== "" ? (
                      <button type="button" className="text-button" onClick={clearHomeSafeSearch}>
                        Clear search
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="icon-button home-safe-search-close"
                        aria-label="Close saved Safe search"
                        onClick={closeHomeSafeSearch}
                      >
                        <Icon name="close" />
                      </button>
                    )}
                  </div>
                  <span id="home-safe-search-help" className="sr-only">
                    Filters saved accounts only. Escape clears the search; press Escape again to
                    close.
                  </span>
                </div>
              )}
              {savedSafes.length === 0 ? (
                <div className="onboarding">
                  <div className="safe-illustration" aria-hidden="true">
                    <div className="safe-door">
                      <span></span>
                      <i></i>
                    </div>
                    <div className="illustration-key">
                      <Icon name="import" size={22} />
                    </div>
                  </div>
                  <p className="eyebrow">START WITH AN EXISTING SAFE</p>
                  <h2>
                    {storageWarning
                      ? "Stored bookmarks need attention."
                      : "Import your first Safe."}
                  </h2>
                  <p>
                    {storageWarning
                      ? "Open Manage Safes to review recovery in Browser data. Stored bookmarks have not been replaced."
                      : "Import a Safe address to see its balance, prepare a payment, and collect an owner approval."}
                  </p>
                  <button className="button button-dark" data-testid="add-safe" onClick={addSafe}>
                    Import existing Safe{" "}
                    <span>
                      <Icon name="arrowRight" />
                    </span>
                  </button>
                  <small>No new account. No change to your owners or funds.</small>
                </div>
              ) : (
                <>
                  {homeSafeMatches.length === 0 && (
                    <p
                      className="home-safe-no-results"
                      role="status"
                      data-testid="home-safe-no-results"
                    >
                      No saved Safes match this search.
                    </p>
                  )}
                  <div className="saved-grid">
                    {homeSafeMatches.map((saved) => (
                      <button
                        className="saved-safe-card"
                        data-testid="saved-safe-card"
                        data-safe-address={saved.safe}
                        data-chain-id={saved.chainId}
                        key={saved.id}
                        type="button"
                        onClick={() => openSaved(saved)}
                        disabled={chainsLoading}
                      >
                        <AccountIcon
                          className="safe-icon"
                          chainId={saved.chainId}
                          safe={saved.safe}
                        />
                        <span className="saved-safe-details">
                          <strong>{saved.name}</strong>
                          <span className="saved-safe-network">
                            {chains.find((chain) => chain.chainId === saved.chainId)?.name ??
                              `Chain ${saved.chainId}`}
                          </span>
                          <code title={saved.safe}>{saved.safe}</code>
                        </span>
                        <span aria-hidden="true">
                          <Icon name="arrowUpRight" />
                        </span>
                      </button>
                    ))}
                  </div>
                  <CrossSafeInbox
                    bookmarks={savedSafes}
                    accounts={activityAccounts}
                    chains={chains}
                    unavailable={Boolean(
                      storageWarning ||
                      sessionBookmarks.current ||
                      activityUnreadable ||
                      activityWarning ||
                      activityProtected,
                    )}
                    onOpen={openInbox}
                  />
                  <p className="local-note">
                    Saved here, on this device. Account balances and owners are read fresh when you
                    open a Safe.
                  </p>
                </>
              )}
            </section>
          ) : view === "manage" ? (
            <section data-testid="manage-safes-view" className="manage-safes-view">
              <button className="back-link" type="button" onClick={goHome}>
                ← Your Safes
              </button>
              <div className="page-heading">
                <div>
                  <p className="eyebrow">SAVED ACCOUNTS</p>
                  <h1 tabIndex={-1}>Manage Safes</h1>
                  <p className="subtitle">
                    Edit account names or remove bookmarks from this browser.
                  </p>
                </div>
                <button className="button button-dark" type="button" onClick={addSafe}>
                  ＋ Add existing Safe
                </button>
              </div>
              {savedSafes.length === 0 ? (
                <div className="manage-empty">
                  <p>
                    {storageWarning
                      ? "Stored bookmarks need attention."
                      : "Your saved account list is empty."}
                  </p>
                  <p className="field-note">
                    {storageWarning
                      ? "Use Browser data below to review recovery without replacing stored data."
                      : "Add an existing Safe to keep its name and address here."}
                  </p>
                </div>
              ) : (
                <ul className="managed-safe-list" aria-label="Manage saved accounts">
                  {savedSafes.map((saved) => (
                    <li
                      className={`managed-safe-row${editingSavedId === saved.id ? " editing" : ""}`}
                      data-testid="manage-safe-row"
                      data-safe-id={saved.id}
                      data-safe-address={saved.safe}
                      data-chain-id={saved.chainId}
                      key={saved.id}
                    >
                      <AccountIcon
                        className="safe-icon"
                        chainId={saved.chainId}
                        safe={saved.safe}
                      />
                      <div className="managed-safe-details">
                        {editingSavedId === saved.id ? (
                          <form
                            className="managed-safe-edit"
                            onSubmit={(event) => saveSavedName(event, saved)}
                          >
                            <label htmlFor="managed-safe-name">Account name</label>
                            <input
                              ref={managedNameInput}
                              id="managed-safe-name"
                              data-testid="managed-safe-name"
                              autoComplete="off"
                              value={savedNameDraft}
                              onChange={(event) => {
                                setSavedNameDraft(event.target.value);
                                setSavedNameError(undefined);
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  cancelSavedName();
                                }
                              }}
                              maxLength={60}
                              aria-invalid={savedNameError !== undefined}
                              aria-describedby={
                                savedNameError ? "managed-safe-name-error" : undefined
                              }
                            />
                            {savedNameError && (
                              <p className="inline-error" id="managed-safe-name-error" role="alert">
                                {savedNameError}
                              </p>
                            )}
                            <div className="managed-edit-actions">
                              <button
                                className="button button-dark"
                                data-testid="save-safe-name"
                                type="submit"
                              >
                                Save name
                              </button>
                              <button
                                className="button button-light"
                                data-testid="cancel-safe-name"
                                type="button"
                                onClick={cancelSavedName}
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        ) : (
                          <div className="managed-safe-name">
                            <h2>{saved.name}</h2>
                          </div>
                        )}
                        <div className="managed-safe-meta" id={`managed-safe-identity-${saved.id}`}>
                          <span className="chain-tag">
                            {chains.find((chain) => chain.chainId === saved.chainId)?.name ??
                              `Chain ${saved.chainId}`}
                          </span>
                          <code>{saved.safe}</code>
                        </div>
                      </div>
                      <details
                        className="disclosure managed-safe-actions"
                        data-testid="managed-safe-actions"
                      >
                        <summary
                          aria-label={`Actions for ${saved.name}`}
                          aria-describedby={`managed-safe-identity-${saved.id}`}
                        >
                          Actions
                        </summary>
                        <div className="managed-safe-action-controls">
                          {editingSavedId !== saved.id && (
                            <button
                              className="text-button managed-rename"
                              data-testid="edit-safe-name"
                              type="button"
                              aria-label={`Rename ${saved.name}`}
                              onClick={() => editSavedName(saved)}
                            >
                              Rename
                            </button>
                          )}
                          <button
                            className="text-button managed-remove"
                            data-testid="remove-managed-safe"
                            type="button"
                            aria-label={`Remove ${saved.name} from this browser`}
                            aria-describedby={`managed-safe-identity-${saved.id}`}
                            onClick={() => removeManagedSafe(saved)}
                          >
                            Remove
                          </button>
                        </div>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
              <p className="local-note">
                These names and bookmarks are local. Changing them does not change any Safe, its
                owners, or its approvals.
              </p>
              <BrowserDataTransfer
                savedSafes={savedSafes}
                savedSafesWarning={storageWarning}
                hasUnsavedBookmarks={sessionBookmarks.current}
                reloadSavedSafes={reloadBrowserDataSafes}
              />
            </section>
          ) : view === "discover" ? (
            importOwner ? (
              <ImportSafes
                key={`${importOwner.account}:${importOwner.chainId}`}
                owner={importOwner}
                chains={chains}
                saved={savedSafes}
                onImport={saveDiscoveredSafes}
                onRename={(id, name) => {
                  updateSafes((current) => renameSavedSafe(current, id, name));
                }}
                onManual={addSafe}
              />
            ) : (
              <section className="flow-page">
                <h1 tabIndex={-1}>Import Safes</h1>
                <p>Reconnect your wallet to discover its Safes, or import by address.</p>
                <button
                  className="button button-dark"
                  onClick={(event) => {
                    event.currentTarget.focus();
                    connectForImport();
                  }}
                  disabled={walletBusy}
                >
                  Connect wallet
                </button>
                <button className="button button-light" onClick={addSafe}>
                  Import by address
                </button>
              </section>
            )
          ) : view === "add" ? (
            <section className="flow-page add-page">
              <button className="back-link" type="button" onClick={goHome}>
                <Icon name="arrowLeft" /> Your Safes
              </button>
              <p className="eyebrow">IMPORT ACCOUNT</p>
              <h1 tabIndex={-1}>Import an existing Safe</h1>
              <p className="subtitle">
                Give it a name you’ll recognise. We’ll check the account onchain.
              </p>
              <div className="import-wallet-choice">
                <button
                  className="button button-dark"
                  type="button"
                  data-testid="discover-from-import"
                  onClick={(event) => {
                    event.currentTarget.focus();
                    connectForImport();
                  }}
                  disabled={walletBusy || busy}
                >
                  Connect wallet to find your Safes
                </button>
                <p>Or import by network and address below.</p>
              </div>
              <form className="flow-surface add-form" onSubmit={(event) => void loadSafe(event)}>
                <label htmlFor="safe-name">
                  Account name <span>Only saved in this browser</span>
                </label>
                <input
                  id="safe-name"
                  data-testid="safe-name"
                  value={safeName}
                  onChange={(event) => setSafeName(event.target.value)}
                  maxLength={60}
                  placeholder="e.g. Family treasury"
                  autoComplete="off"
                />
                <label htmlFor="chain">Network</label>
                <select
                  id="chain"
                  data-testid="chain-select"
                  value={chainId}
                  onChange={(event) => changeAccount(event.target.value, address)}
                  disabled={chainsLoading}
                >
                  <option value="" disabled>
                    {chainsLoading ? "Loading networks…" : "Choose a network"}
                  </option>
                  {chains.map((chain) => (
                    <option value={chain.chainId} key={chain.chainId}>
                      {chain.name}
                    </option>
                  ))}
                </select>
                <label htmlFor="safe-address">Safe address</label>
                <input
                  id="safe-address"
                  data-testid="safe-address"
                  value={address}
                  onChange={(event) => changeAccount(chainId, event.target.value)}
                  placeholder="0x…"
                  spellCheck={false}
                  autoComplete="off"
                />
                <p className="field-note">
                  This saves a bookmark. It doesn’t deploy a Safe, move funds, or change who can
                  sign.
                </p>
                <button
                  className="button button-dark full-width"
                  data-testid="load-safe"
                  disabled={busy || chainsLoading || !chainId || !address}
                >
                  Import Safe{" "}
                  <span>
                    <Icon name="arrowRight" />
                  </span>
                </button>
                {!chainsLoading && chains.length === 0 && (
                  <p className="field-note">No networks are configured for this app.</p>
                )}
              </form>
            </section>
          ) : view === "overview" ? (
            <section
              data-testid={accountSafe ? "account-section" : "account-loading"}
              aria-busy={accountSafe ? undefined : pending === "safe"}
            >
              <button className="back-link mobile-home" type="button" onClick={goHome}>
                <Icon name="arrowLeft" /> Your Safes
              </button>
              <div className="account-page-heading">
                <h1 tabIndex={-1}>
                  {transactionHash && accountSection === "transactions"
                    ? "Transaction"
                    : accountSections.find((section) => section.id === accountSection)?.label}
                </h1>
                {accountSection === "assets" && accountSafe && (
                  <button
                    className="button button-light"
                    data-testid="receive-transaction"
                    type="button"
                    onClick={(event) => {
                      event.currentTarget.focus();
                      setReceiveOpen(true);
                    }}
                  >
                    <Icon name="arrowDown" size={16} /> Receive
                  </button>
                )}
                {accountSection === "transactions" && transactionHash && accountSafe && (
                  <button
                    className="text-button"
                    type="button"
                    aria-label="Copy transaction link"
                    onClick={() =>
                      void copyValue(
                        new URL(
                          buildRoute(
                            safeRoute(
                              accountSafe,
                              "transactions",
                              transactionKind,
                              transactionHash,
                              approvalOwner,
                            ),
                          ),
                          location.origin,
                        ).href,
                        "link",
                      )
                    }
                  >
                    Copy link <Icon name="copy" size={14} />
                  </button>
                )}
                {accountSection === "settings" && activeId && (
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => setRenaming(!renaming)}
                  >
                    Rename Safe
                  </button>
                )}
              </div>
              {renaming && accountSection === "settings" && (
                <form className="rename-form" onSubmit={rename}>
                  <label htmlFor="rename-safe">Account name</label>
                  <input
                    id="rename-safe"
                    value={safeName}
                    onChange={(event) => setSafeName(event.target.value)}
                    maxLength={60}
                  />
                  <button className="button button-light">Save name</button>
                </form>
              )}
              {accountSafe ? (
                <>
                  <div
                    className="account-pane"
                    hidden={accountSection !== "overview" && accountSection !== "assets"}
                  >
                    <TrackedTokens
                      key={`${accountSafe.chainId}:${accountSafe.safe}`}
                      safe={accountSafe}
                      disabled={busy || walletBusy}
                      onSend={startTokenSend}
                      preferences={trackedTokenPreferences}
                      readCache={tokenReadCache}
                      transactionTokens={transactionTokens}
                      transactionGeneration={tokenGeneration}
                      onTokenResults={setTokenResults}
                      assetsRevision={balanceRevision}
                      active={accountSection === "overview" || accountSection === "assets"}
                      previewLimit={accountSection === "overview" ? 5 : undefined}
                      assetsLink={
                        <a
                          href={buildRoute(safeRoute(accountSafe, "assets"))}
                          onClick={(event) => {
                            if (
                              event.button ||
                              event.metaKey ||
                              event.ctrlKey ||
                              event.shiftKey ||
                              event.altKey
                            )
                              return;
                            event.preventDefault();
                            const destination = event.currentTarget.pathname;
                            showAccountSection("assets");
                            requestAnimationFrame(() => {
                              const heading = document.getElementById("tracked-token-heading");
                              if (
                                window.location.pathname === destination &&
                                heading?.getClientRects().length
                              )
                                heading.focus();
                            });
                          }}
                        >
                          View all assets <Icon name="arrowRight" size={14} />
                        </a>
                      }
                      renderSummary={
                        accountSection === "overview" || accountSection === "assets"
                          ? (portfolio, assetState) => (
                              <div
                                className={
                                  accountSection === "overview"
                                    ? "overview-portfolio"
                                    : "assets-portfolio"
                                }
                                data-testid={
                                  accountSection === "overview"
                                    ? "overview-portfolio"
                                    : "assets-portfolio"
                                }
                                aria-busy={assetState.refreshing}
                              >
                                <span className="eyebrow">
                                  {portfolio.partial && portfolio.cents !== undefined
                                    ? "PRICED ASSETS"
                                    : "ESTIMATED VALUE"}
                                </span>
                                <div
                                  className="overview-portfolio-value"
                                  data-testid="portfolio-usd-value"
                                >
                                  {portfolio.coverage === "pending" &&
                                  portfolio.cents === undefined ? (
                                    <LoadingPlaceholder label="Loading portfolio" shape="value" />
                                  ) : portfolio.cents === undefined ? (
                                    "—"
                                  ) : (
                                    portfolio.label
                                  )}
                                </div>
                                <p className="overview-portfolio-note">
                                  {assetState.refreshing ? (
                                    <LoadingPlaceholder label="Refreshing assets" shape="line" />
                                  ) : portfolio.partial && portfolio.cents !== undefined ? (
                                    portfolio.coverage === "pending" ? (
                                      "Partial value · asset discovery in progress"
                                    ) : portfolio.coverage === "partial" ? (
                                      "Partial value · more assets may be available"
                                    ) : portfolio.coverage === "unavailable" ? (
                                      "Partial value · asset discovery unavailable"
                                    ) : portfolio.missingAssets > 0 ? (
                                      `Partial value · ${portfolio.missingAssets} ${portfolio.missingAssets === 1 ? "asset" : "assets"} not valued`
                                    ) : (
                                      "Partial value"
                                    )
                                  ) : portfolio.cents !== undefined ? (
                                    "Indicative USD value of observed holdings"
                                  ) : portfolio.coverage === "pending" ? (
                                    "Asset discovery in progress"
                                  ) : portfolio.coverage === "partial" ? (
                                    "More assets may be available"
                                  ) : portfolio.coverage === "unavailable" ? (
                                    "Asset discovery unavailable"
                                  ) : portfolio.excludedAssets > 0 ? (
                                    "Portfolio value incomplete"
                                  ) : (
                                    "Current prices or balances are unavailable"
                                  )}
                                  {portfolio.excludedAssets > 0 && (
                                    <span data-testid="portfolio-excluded-assets">
                                      {" · "}
                                      {portfolio.excludedAssets} hidden{" "}
                                      {portfolio.excludedAssets === 1 ? "asset" : "assets"} excluded
                                    </span>
                                  )}
                                </p>
                                {accountSection === "overview" && (
                                  <div className="overview-portfolio-actions">
                                    <button
                                      className="button button-dark"
                                      data-testid="send-transaction"
                                      type="button"
                                      onClick={startNativeSend}
                                    >
                                      <Icon name="arrowUpRight" size={16} /> Send
                                    </button>
                                    <button
                                      className="button button-light"
                                      data-testid="receive-transaction"
                                      type="button"
                                      onClick={(event) => {
                                        event.currentTarget.focus();
                                        setReceiveOpen(true);
                                      }}
                                    >
                                      <Icon name="arrowDown" size={16} /> Receive
                                    </button>
                                    <span
                                      className="overview-native-balance"
                                      data-testid="native-balance"
                                    >
                                      {balance && selectedChain ? (
                                        `${assetBalanceLabel(balance.balance, selectedChain.nativeCurrencyDecimals)} ${selectedChain.nativeCurrencySymbol}`
                                      ) : balanceState === "loading" ||
                                        balanceState === "refreshing" ? (
                                        <LoadingPlaceholder
                                          label="Loading native balance"
                                          shape="compact"
                                        />
                                      ) : (
                                        "Balance unavailable"
                                      )}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )
                          : undefined
                      }
                      renderAside={
                        accountSection === "overview"
                          ? (snapshots) => (
                              <OverviewPending
                                safe={accountSafe}
                                account={currentActivityAccount}
                                generation={currentActivityStore.generation}
                                refreshState={currentActivityState}
                                refreshFailure={pendingPreviewFailure}
                                tokens={snapshots}
                                currency={selectedChain}
                                importing={activityBusy}
                                automaticEvidence={
                                  foreground &&
                                  !busy &&
                                  !walletBusy &&
                                  !activityProtected &&
                                  !activityUnreadable
                                }
                                evidenceGeneration={`${currentActivityStore.generation}:${currentActivityState?.epoch}`}
                                onOpen={() => showAccountSection("transactions")}
                                onTransaction={(hash) => showTransaction("pending", hash)}
                              />
                            )
                          : undefined
                      }
                      nativeAsset={
                        selectedChain
                          ? {
                              snapshot: balance,
                              currency: selectedChain,
                              status: balanceState,
                              onSend: startNativeSend,
                              onRefresh: () => setBalanceRevision((value) => value + 1),
                            }
                          : undefined
                      }
                    />
                  </div>
                  <div className="account-pane" hidden={accountSection !== "transactions"}>
                    {publications.activity}
                    {retainedFirst && !retainedEvidence && retainedLookup?.status !== "blocked" && (
                      <p role="status" data-testid="retained-transaction-loading">
                        Finding this transaction…
                      </p>
                    )}
                    {retainedEvidence && retainedAnalysis && (
                      <section className="safe-activity" data-testid="retained-transaction">
                        <div className="section-heading">
                          <h2>
                            #{retainedEvidence.proposal.transaction.nonce} ·{" "}
                            {retainedSummary?.title ?? "Transaction"}
                          </h2>
                          <button
                            className="button button-light"
                            type="button"
                            disabled={busy || walletBusy}
                            title="Check current owners and nonce before signing"
                            onClick={() => void openRetainedTransaction()}
                          >
                            Review for signing
                          </button>
                        </div>
                        <p className="safe-activity-note">
                          {
                            new Set(
                              retainedEvidence.observations.flatMap((entry) =>
                                entry.record.approvalCandidates.map(
                                  (candidate) => `${candidate.owner}:${candidate.signature}`,
                                ),
                              ),
                            ).size
                          }{" "}
                          imported approval candidates · Check current approvals in Review.
                        </p>
                        <TransactionIntentActions
                          analysis={retainedAnalysis}
                          currency={selectedChain}
                        />
                        {!isAdministrativeIntentKind(retainedAnalysis.intents.actions[0]?.kind) && (
                          <TransactionExplanation
                            explanation={retainedAnalysis.explanation}
                            nativeCurrency={selectedChain}
                            allowLookups={false}
                            compact
                            variant="activity"
                          />
                        )}
                        {retainedEvidence.proposal.transaction.operation === 1 && (
                          <p className="delegate-note">
                            Delegatecall runs target code using the Safe’s storage. Review its
                            target and complete calldata before approving.
                          </p>
                        )}
                        {(retainedEvidence.proposal.transaction.safeTxGas !== "0" ||
                          retainedEvidence.proposal.transaction.baseGas !== "0" ||
                          retainedEvidence.proposal.transaction.gasPrice !== "0" ||
                          retainedEvidence.proposal.transaction.gasToken !== zeroAddress ||
                          retainedEvidence.proposal.transaction.refundReceiver !== zeroAddress) && (
                          <p className="review-risk-note" data-testid="retained-refund-warning">
                            Custom gas or refund settings. Review transaction data before signing.
                          </p>
                        )}
                        <details className="disclosure" data-testid="retained-observations">
                          <summary>Available approvals and source observations</summary>
                          <p className="safe-activity-note">
                            Retained source evidence · {retainedEvidence.observations.length}{" "}
                            observations
                            {retainedEvidence.nextOffset !== null ? " · Partial view" : ""}
                          </p>
                          {retainedEvidence.observations.map((observation) => (
                            <div
                              key={`${observation.captureId}:${observation.kind}:${observation.offset}`}
                            >
                              <strong>
                                {observation.kind === "pending"
                                  ? "Pending when captured"
                                  : "Execution reported by source"}
                              </strong>
                              <p>
                                {observation.record.approvalCandidates.length} approval candidates ·
                                Retrieved {new Date(observation.retrievedAt).toLocaleString()}
                              </p>
                              {observation.record.approvalCandidates.map((candidate, index) => (
                                <details className="disclosure" key={index}>
                                  <summary>
                                    <code>{candidate.owner}</code>
                                  </summary>
                                  <textarea
                                    readOnly
                                    rows={3}
                                    value={candidate.signature}
                                    aria-label={`Candidate signature from ${candidate.owner}`}
                                  />
                                </details>
                              ))}
                              <p className="muted">
                                Capture {observation.captureState} · Source page{" "}
                                {observation.hasMore
                                  ? "reported more rows"
                                  : "reported no continuation"}
                                <br />
                                {observation.captureId} · Expires{" "}
                                {new Date(observation.expiresAt).toLocaleString()}
                              </p>
                              <pre className="retained-import-json">
                                {JSON.stringify(observation.record.source, null, 2)}
                              </pre>
                            </div>
                          ))}
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => void clearActivity(retainedEvidence.scope)}
                          >
                            Clear local snapshot
                          </button>
                          {retainedEvidence.nextOffset !== null && (
                            <p>
                              Only the first two observations are shown. Further retained
                              observations may contain other approvals.
                            </p>
                          )}
                        </details>
                        <details className="disclosure safe-activity-transaction-data">
                          <summary>Transaction data</summary>
                          <p>
                            <code>{retainedEvidence.proposal.safeTxHash}</code>
                          </p>
                          <TransactionFields proposal={retainedEvidence.proposal} />
                        </details>
                      </section>
                    )}
                    {!retainedEvidence &&
                      (!retainedFirst ||
                        (retainedLookup?.status === "blocked" &&
                          retainedLookup.key === exactRetainedKey)) && (
                        <SafeActivity
                          layout="transactions"
                          refreshState={currentActivityState}
                          refreshNote={
                            activityRefreshNote?.scope === activityScope(accountSafe)
                              ? activityRefreshNote.text
                              : undefined
                          }
                          active={accountSection === "transactions" && !retainedFirst}
                          automaticEvidence={
                            foreground &&
                            !activityUnreadable &&
                            walletChoice === undefined &&
                            !newTransactionOpen &&
                            !receiveOpen &&
                            !safePickerOpen
                          }
                          tokenSnapshots={knownTokenSnapshots}
                          pendingTokenReads={pendingTokenReads}
                          currentNonce={accountSafe.nonce}
                          selectedKind={transactionKind}
                          selectedHash={transactionHash}
                          selectedOwner={approvalOwner}
                          selectedIncoming={incomingReference}
                          selectedHistoryFilter={historyFilter}
                          onHistoryFilterChange={showHistoryFilter}
                          onSelectIncoming={showIncoming}
                          onSelectKind={(kind) => showTransaction(kind)}
                          onSelectTransaction={(kind, hash, owner) =>
                            showTransaction(kind, hash, owner)
                          }
                          onSendAgain={startSendAgain}
                          scope={accountSafe}
                          account={activityAccounts.find(
                            (account) => activityScope(account) === activityScope(accountSafe),
                          )}
                          transient={activityTransientPages}
                          currency={selectedChain}
                          busy={busy || walletBusy}
                          importing={activityBusy}
                          warning={
                            activityRecoveryPage && activityProtected ? undefined : activityWarning
                          }
                          paused={
                            activityProtected || accountSection !== "transactions" || retainedFirst
                          }
                          reviewFeedback={activityReviewFeedback}
                          onCancelReview={() => invalidate(true)}
                          onContinue={(kind, offset) =>
                            void queueActivityPages([
                              {
                                chainId: accountSafe.chainId,
                                safe: accountSafe.safe,
                                kind,
                                offset,
                              },
                            ])
                          }
                          automaticOffsets={automaticActivityOffsets}
                          automationEpoch={`${currentActivityStore.generation}:${currentActivityState?.epoch}`}
                          onAutoContinue={(kind, offset) => {
                            if (!activityControl.current && foreground && !busy && !walletBusy)
                              void queueActivityPages(
                                [
                                  {
                                    chainId: accountSafe.chainId,
                                    safe: accountSafe.safe,
                                    kind,
                                    offset,
                                  },
                                ],
                                true,
                              );
                          }}
                          onReview={(row, page) => void openActivity(row, page)}
                          onReject={(row, page) => void openActivity(row, page, "reject")}
                          onClear={() => void clearActivity(accountSafe)}
                          onExportTransient={activityDownloadRequested}
                          incomingTransfers={
                            api.backgroundImportsAvailable() ? api.incomingTransfers : undefined
                          }
                          incomingTransfersActive={
                            !retainedFirst &&
                            foreground &&
                            !busy &&
                            !walletBusy &&
                            !activityBusy &&
                            !activityProtected &&
                            !activityUnreadable &&
                            !sessionBookmarks.current &&
                            walletChoice === undefined &&
                            !newTransactionOpen &&
                            !receiveOpen &&
                            !safePickerOpen &&
                            currentActivityState?.automatic !== false
                          }
                        />
                      )}
                  </div>
                  <div className="account-pane" hidden={accountSection !== "contacts"}>
                    <Contacts
                      chainId={accountSafe.chainId}
                      networkName={selectedChain?.name}
                      initialSession={
                        contactsReturn?.scope === activityScope(accountSafe)
                          ? contactsReturn.session
                          : undefined
                      }
                      onRestored={consumeContactsReturn}
                      sendDisabled={
                        busy || walletBusy || proposal !== undefined || hasUndownloadedApprovals
                      }
                      onSend={startContactSend}
                    />
                    <details className="disclosure browser-data-entry">
                      <summary>Export or import browser data</summary>
                      <BrowserDataTransfer
                        savedSafes={savedSafes}
                        savedSafesWarning={storageWarning}
                        hasUnsavedBookmarks={sessionBookmarks.current}
                        reloadSavedSafes={reloadBrowserDataSafes}
                      />
                    </details>
                  </div>
                  <div className="account-pane" hidden={accountSection !== "settings"}>
                    <section className="account-details">
                      <div className="section-heading">
                        <h2>Account details</h2>
                        <span className="quiet-badge">Safe {accountSafe.version}</span>
                      </div>
                      <dl className="facts account-detail-list">
                        <div>
                          <dt>Address</dt>
                          <dd>
                            <code>{accountSafe.safe}</code>
                          </dd>
                        </div>
                        <div>
                          <dt>Network</dt>
                          <dd>
                            {selectedChain?.name}{" "}
                            <span className="muted">
                              · Chain <code>{accountSafe.chainId}</code>
                            </span>
                          </dd>
                        </div>
                        <div>
                          <dt>Current nonce</dt>
                          <dd>
                            <code>{accountSafe.nonce}</code>
                          </dd>
                        </div>
                      </dl>
                      <SafeGovernance
                        state={accountSafe}
                        networkName={selectedChain?.name}
                        connectedOwner={wallet?.account}
                        disabled={busy || walletBusy}
                        onReview={reviewGovernanceChange}
                      />
                      <p className="field-note">
                        Owners, threshold and nonce checked at block {accountSafe.blockNumber}. Safu
                        rechecks them before signing and execution.
                      </p>
                      <SettingsExtensions
                        reference={{
                          chainId: accountSafe.chainId,
                          safe: accountSafe.safe,
                          version: accountSafe.version,
                        }}
                        active={
                          accountSection === "settings" &&
                          foreground &&
                          !busy &&
                          !walletBusy &&
                          walletChoice === undefined &&
                          !newTransactionOpen &&
                          !receiveOpen &&
                          !safePickerOpen
                        }
                      />
                    </section>
                    {activeId && (
                      <details className="disclosure advanced-actions">
                        <summary>Advanced actions</summary>
                        <button
                          className="text-button remove-button"
                          data-testid="remove-saved-safe"
                          type="button"
                          onClick={forget}
                        >
                          Remove from this browser
                        </button>
                      </details>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {accountSection === "overview" ? (
                    <AccountLoadingWorkspace loading={pending === "safe"} />
                  ) : (
                    <div className="loading-account">
                      <p>
                        {pending === "safe"
                          ? "Reading your Safe…"
                          : "This account could not be loaded."}
                      </p>
                    </div>
                  )}
                  {!pending && (
                    <div className="loading-account">
                      {accountSection !== "overview" && <p>This account could not be loaded.</p>}
                      <button
                        className="button button-light"
                        onClick={() =>
                          visitRoute(
                            parseRoute(`${location.pathname}${location.search}${location.hash}`),
                          )
                        }
                      >
                        Try again
                      </button>
                      {activeId && (
                        <button
                          className="text-button remove-button"
                          data-testid="remove-saved-safe"
                          type="button"
                          onClick={forget}
                        >
                          Remove from this browser
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          ) : view === "batch" && accountSafe && selectedChain ? (
            <section>
              <button
                className="back-link"
                data-testid="batch-back"
                type="button"
                onClick={() => navigate("overview")}
              >
                <Icon name="arrowLeft" /> Back to account
              </button>
              <h1 tabIndex={-1}>Batch transaction</h1>
              <p className="subtitle">
                From {accountName} <span className="chain-tag">{selectedChain.name}</span>
              </p>
              <BatchComposer
                key={`${accountSafe.chainId}:${accountSafe.safe}`}
                importInitiallyOpen={batchImportInitiallyOpen}
                draft={
                  batchDraftScope === `${accountSafe.chainId}:${accountSafe.safe}`
                    ? batchDraft
                    : initialBatchDraft()
                }
                safe={accountSafe}
                cache={tokenReadCache}
                tokenRevision={`${balanceRevision}:0`}
                currency={selectedChain}
                networkName={selectedChain.name}
                disabled={busy || walletBusy}
                onChange={(next, expected) =>
                  changeBatchDraft(next, expected, `${accountSafe.chainId}:${accountSafe.safe}`)
                }
                onReview={reviewNativeBatch}
                onSingleImport={reviewSingleBuilderImport}
                reviewError={nativeBatchError}
              />
            </section>
          ) : view === "contract" && accountSafe ? (
            <section>
              <button
                className="back-link"
                data-testid="contract-back"
                type="button"
                onClick={() => navigate("overview")}
              >
                <Icon name="arrowLeft" /> Back to account
              </button>
              <h1 tabIndex={-1}>Interact with contract</h1>
              <p className="subtitle">
                From {accountName} <span className="chain-tag">{selectedChain?.name}</span>
              </p>
              <ContractInteraction
                key={`${accountSafe.chainId}:${accountSafe.safe}`}
                safe={accountSafe}
                networkName={selectedChain?.name}
                draft={contractDraft}
                disabled={busy || walletBusy}
                onChange={changeContractDraft}
                onLookupResult={setContractDraft}
                onReview={reviewContract}
                reviewError={contractError}
              />
            </section>
          ) : view === "send" ? (
            <section className="flow-page" data-testid="send-view">
              <button
                className="back-link"
                data-testid="cancel-transaction"
                type="button"
                onClick={leaveSend}
              >
                <Icon name="arrowLeft" /> {accountName}
              </button>
              <div className="step-label">
                <span className="active">1. Details</span>
                <span>2. Review</span>
                <span>3. Approval</span>
              </div>
              <h1 tabIndex={-1}>Send</h1>
              <p className="subtitle">
                From {accountName} <span className="chain-tag">{selectedChain?.name}</span>
              </p>
              <form className="flow-surface send-form" onSubmit={compose}>
                {sendAssets.length > 0 && (
                  <>
                    <label htmlFor="send-asset">Asset</label>
                    <select
                      id="send-asset"
                      data-testid="send-asset"
                      value={sendToken?.token ?? "native"}
                      disabled={busy || walletBusy}
                      onChange={(event) => {
                        const selected =
                          event.target.value === "native"
                            ? undefined
                            : sendAssets.find((token) => token.token === event.target.value);
                        if (event.target.value !== "native" && !selected) return;
                        invalidate(true);
                        clearProposal();
                        setInspection(undefined);
                        setSendAgainPrefill(undefined);
                        setSendToken(selected);
                        setDraft((previous) => ({ to: previous.to, amount: "", data: "0x" }));
                      }}
                    >
                      <option value="native">
                        {selectedChain?.nativeCurrencySymbol ?? "Native currency"}
                      </option>
                      {sendAssets.map((token) => (
                        <option value={token.token} key={token.token}>
                          {token.symbol ?? "Token"} · {short(token.token)}
                        </option>
                      ))}
                    </select>
                  </>
                )}
                {sendToken && (
                  <div className="token-send-asset" data-testid="send-token-context">
                    <span className="eyebrow">TOKEN</span>
                    <strong>{sendToken.symbol ?? "Token transfer"}</strong>
                    <code>{sendToken.token}</code>
                  </div>
                )}
                {sendAgainPrefill && (
                  <>
                    <p className="field-note" data-testid="send-again-provenance">
                      Prefilled from History. Review creates a new transaction.
                    </p>
                    <details className="disclosure field-note" data-testid="send-again-units">
                      <summary>Exact copied units</summary>
                      <div>
                        <code>
                          {sendAgainPrefill.prefill.candidate.kind === "token-shaped"
                            ? sendAgainPrefill.prefill.candidate.baseUnits
                            : sendAgainPrefill.prefill.candidate.value}
                        </code>{" "}
                        base units
                        {sendAgainPrefill.prefill.candidate.kind === "token-shaped" &&
                          sendAgainPrefill.prefill.token && (
                            <>
                              {" "}
                              · observed decimals {sendAgainPrefill.prefill.token.decimals} at block{" "}
                              {sendAgainPrefill.prefill.token.blockNumber}
                            </>
                          )}
                      </div>
                    </details>
                  </>
                )}
                <label htmlFor="transaction-to">Recipient address</label>
                <div className="contact-address-control">
                  <input
                    id="transaction-to"
                    data-testid="transaction-to"
                    value={draft.to}
                    onChange={(event) => changeDraft({ ...draft, to: event.target.value })}
                    placeholder="0x…"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {accountSafe && (
                    <ContactPickerButton
                      chainId={accountSafe.chainId}
                      networkName={selectedChain?.name}
                      disabled={busy || walletBusy}
                      testId="choose-send-contact"
                      onSelect={(to) => changeDraft({ ...draft, to })}
                    />
                  )}
                </div>
                {contactSend && draft.to === contactSend.contact.address && (
                  <p className="field-note" data-testid="contact-send-label">
                    {contactSend.contact.name} · Saved contact
                  </p>
                )}
                <div className="send-amount-label">
                  <label htmlFor="transaction-value">Amount</label>
                  <button
                    type="button"
                    className="text-button"
                    data-testid="send-max"
                    disabled={busy || walletBusy || maximumSendAmount === undefined}
                    title="Use the full observed balance"
                    onClick={() => {
                      if (maximumSendAmount !== undefined)
                        changeDraft({ ...draft, amount: maximumSendAmount });
                    }}
                  >
                    Max
                  </button>
                </div>
                <div className={`amount-input${sendToken ? " token-amount-input" : ""}`}>
                  <input
                    id="transaction-value"
                    data-testid="transaction-value"
                    value={draft.amount}
                    onChange={(event) => changeDraft({ ...draft, amount: event.target.value })}
                    inputMode="decimal"
                    placeholder="0.00"
                    autoComplete="off"
                    maxLength={120}
                  />
                  <span>
                    {sendToken
                      ? (sendToken.symbol ?? "token units")
                      : selectedChain?.nativeCurrencySymbol}
                  </span>
                </div>
                {sendToken && sendToken.balance !== null && sendToken.decimals !== null && (
                  <p className="available-balance">
                    Observed balance: {formatUnits(BigInt(sendToken.balance), sendToken.decimals)}{" "}
                    {sendToken.symbol ?? "token units"} at block {sendToken.blockNumber}
                  </p>
                )}
                {!sendToken && balanceState === "ready" && balance && selectedChain && (
                  <p className="available-balance">
                    Observed balance:{" "}
                    {formatUnits(BigInt(balance.balance), selectedChain.nativeCurrencyDecimals)}{" "}
                    {selectedChain.nativeCurrencySymbol} at block {balance.blockNumber}
                  </p>
                )}
                {!sendToken && (
                  <details className="disclosure advanced-fields">
                    <summary>Add contract calldata</summary>
                    <label htmlFor="transaction-data">Raw calldata</label>
                    <textarea
                      id="transaction-data"
                      data-testid="transaction-data"
                      value={draft.data}
                      onChange={(event) => changeDraft({ ...draft, data: event.target.value })}
                      rows={4}
                      spellCheck={false}
                    />
                    <p className="field-note">
                      Sending calldata may call a contract. Review the complete hex before signing.
                    </p>
                  </details>
                )}
                <div className="send-note">
                  <span aria-hidden="true">
                    <Icon name="device" />
                  </span>
                  <p>
                    You’ll review the transaction before your wallet is asked to approve anything.
                  </p>
                </div>
                {sendError && (
                  <p
                    className="inline-error"
                    role="alert"
                    id="send-review-error"
                    data-testid="send-review-error"
                  >
                    {sendError}
                  </p>
                )}
                <button
                  className="button button-dark full-width"
                  ref={sendReviewButton}
                  data-testid="compose-proposal"
                  aria-describedby={sendError ? "send-review-error" : undefined}
                  disabled={busy || !accountSafe || !draft.to || !draft.amount}
                >
                  Review transaction{" "}
                  <span>
                    <Icon name="arrowRight" />
                  </span>
                </button>
              </form>
            </section>
          ) : view === "import" ? (
            <section className="flow-page">
              <button
                className="back-link"
                data-testid="import-proposal-back"
                type="button"
                onClick={leaveImporter}
              >
                <Icon name="arrowLeft" />{" "}
                {importOrigin.view === "home" ? "Your Safes" : importOrigin.name}
              </button>
              <h1 tabIndex={-1}>Open transaction</h1>
              <p className="subtitle">
                Open a proposal, proposal and approvals handoff, or combined approval evidence file.
                Safu checks the transaction against its account and network before approval.
              </p>
              <form className="flow-surface" onSubmit={(event) => void importJson(event)}>
                <label htmlFor="proposal-file">Choose a transaction file</label>
                <input
                  id="proposal-file"
                  data-testid="proposal-file"
                  type="file"
                  accept=".json,application/json"
                  onChange={(event) => void readFile(event.target.files?.[0], event.currentTarget)}
                />
                <details className="disclosure advanced-fields">
                  <summary>Or paste transaction JSON</summary>
                  <label htmlFor="proposal-import">
                    Proposal, proposal and approvals handoff, or combined approval evidence JSON
                  </label>
                  <textarea
                    id="proposal-import"
                    data-testid="proposal-import"
                    value={importText}
                    onChange={(event) => {
                      const file = mainElement.current?.querySelector<HTMLInputElement>(
                        '[data-testid="proposal-file"]',
                      );
                      if (file) file.value = "";
                      invalidate(true);
                      setImportText(event.target.value);
                      clearProposal();
                      setInspection(undefined);
                    }}
                    rows={8}
                    spellCheck={false}
                  />
                </details>
                <p className="field-note">
                  Files up to 1 MiB. Evidence is recovered locally, then the transaction is sent to
                  Safu’s RPC service for a fresh account check. Handoff approvals are counted only
                  after that check confirms their current owners.
                </p>
                {handoffProposalRecovery?.revision === revision.current &&
                  handoffProposalRecovery.input === importText && (
                    <div className="inline-message" data-testid="handoff-proposal-recovery">
                      <p role="status">
                        The proposal is canonical, but these approvals cannot be used for the
                        current Safe. You can open the proposal without them and run a new account
                        check.
                      </p>
                      <button
                        className="text-button"
                        type="button"
                        data-testid="open-handoff-proposal-only"
                        disabled={busy || walletBusy || chainsLoading}
                        onClick={openHandoffProposalOnly}
                      >
                        Open proposal without approvals
                      </button>
                    </div>
                  )}
                <button
                  className="button button-dark full-width"
                  data-testid="import-proposal"
                  disabled={busy || walletBusy || chainsLoading || !importText}
                >
                  Review imported proposal{" "}
                  <span>
                    <Icon name="arrowRight" />
                  </span>
                </button>
                {(pending === "file" || pending === "inspection") && (
                  <button
                    className="text-button"
                    type="button"
                    data-testid="cancel-transaction-input"
                    onClick={cancelTransactionInput}
                  >
                    Cancel check
                  </button>
                )}
              </form>
            </section>
          ) : proposal ? (
            <section className="review-page" data-testid="transaction-review">
              <button
                className="back-link"
                data-testid="edit-transaction"
                type="button"
                onClick={(event) => {
                  event.currentTarget.focus();
                  leaveReview();
                }}
              >
                <Icon name="arrowLeft" />{" "}
                {proposalSource === "cancellation"
                  ? "Back to transactions"
                  : proposalSource === "activity"
                    ? "Back to account"
                    : proposalSource === "import"
                      ? "Back to import"
                      : proposalSource === "settings"
                        ? "Back to Settings"
                        : "Edit transaction"}
              </button>
              <div className="review-heading">
                <div className={compactReviewIdentity ? "review-title-with-safe" : undefined}>
                  <h1 tabIndex={-1}>Review transaction</h1>
                  {compactReviewIdentity && (
                    <details
                      key={`${proposal.chainId}:${proposal.safe}:${proposal.safeTxHash}`}
                      className="disclosure review-matched-safe"
                      data-testid="review-matched-safe-details"
                    >
                      <summary>Safe details</summary>
                      <div>
                        <span data-testid="review-matched-safe-name">{accountName}</span>
                        <span data-testid="review-matched-safe-chain">{proposalChain?.name}</span>
                        <code data-testid="review-safe-address-exact">{proposal.safe}</code>
                      </div>
                    </details>
                  )}
                </div>
                {matchingInspection && approvalNonceRelation && (
                  <span
                    className={`quiet-badge${approvalNonceRelation === "stale" ? " conflict" : ""}`}
                  >
                    {approvalNonceRelation === "current"
                      ? "Hash checked"
                      : approvalNonceRelation === "queued"
                        ? "Queued transaction"
                        : "Nonce consumed"}
                  </span>
                )}
              </div>
              {!compactReviewIdentity && (
                <section
                  className="review-account-summary review-identity"
                  aria-labelledby="review-account-heading"
                  data-testid="review-account-summary"
                >
                  <p className="eyebrow">From</p>
                  <h2 id="review-account-heading">{accountName}</h2>
                  <span className="chain-tag">{proposalChain?.name}</span>
                  <code className="review-safe-address">{proposal.safe}</code>
                  <details
                    className="review-safe-address-disclosure"
                    data-testid="review-safe-address-disclosure"
                  >
                    <summary aria-label={`Safe address ${proposal.safe}`}>
                      <code>{short(proposal.safe)}</code>
                      <Icon name="chevronDown" size={12} />
                    </summary>
                    <code data-testid="review-safe-address-exact">{proposal.safe}</code>
                  </details>
                </section>
              )}
              <div className="review-grid">
                <div className="review-main">
                  {proposal.transaction.data === "0x" &&
                    proposal.transaction.to === proposal.safe &&
                    isSafeCancellationProposal(proposal) && (
                      <section className="review-risk-note" data-testid="cancellation-review">
                        <h2>On-chain rejection · #{proposal.transaction.nonce}</h2>
                        <p>
                          A separate zero-value Safe transaction. If it executes first, every other
                          proposal at this nonce becomes stale. Preparing or approving it does not
                          reject a transaction.
                        </p>
                        {approvalNonceRelation === "queued" && (
                          <p>
                            Earlier transactions may change owners or the threshold before this can
                            execute.
                          </p>
                        )}
                        {cancellationReview?.hash === proposal.safeTxHash && (
                          <details className="disclosure">
                            <summary>Original proposal</summary>
                            <a
                              href={buildRoute(
                                safeRoute(
                                  cancellationReview.target,
                                  "transactions",
                                  "pending",
                                  cancellationReview.target.safeTxHash,
                                ),
                              )}
                              onClick={(event) =>
                                accountLink(event, () =>
                                  requestReviewExit({
                                    kind: "route",
                                    route: safeRoute(
                                      cancellationReview.target,
                                      "transactions",
                                      "pending",
                                      cancellationReview.target.safeTxHash,
                                    ),
                                  }),
                                )
                              }
                            >
                              <code>{cancellationReview.target.safeTxHash}</code>
                            </a>
                          </details>
                        )}
                      </section>
                    )}
                  {activeGovernanceReview && (
                    <SafeGovernanceReview plan={activeGovernanceReview.plan} />
                  )}
                  {transactionAnalysis &&
                    intentAnalysis?.actions[0]?.kind === "batch" &&
                    nativeBatchReview?.hash !== proposal.safeTxHash &&
                    !embeddedBatchOverview && (
                      <TransactionIntentActions
                        analysis={transactionAnalysis}
                        nestedEvidence={nestedReview.evidence}
                        currency={proposalChain}
                      />
                    )}
                  {administrativeIntent && transactionAnalysis ? (
                    <TransactionIntentActions
                      analysis={transactionAnalysis}
                      currency={proposalChain}
                      frozenContractEvidence={
                        contractReview?.hash === proposal.safeTxHash &&
                        contractReview.chainId === proposal.chainId &&
                        contractReview.target === proposal.transaction.to &&
                        contractReview.data === proposal.transaction.data
                          ? contractReview.evidence
                          : undefined
                      }
                    />
                  ) : nativeBatchReview?.hash === proposal.safeTxHash && proposalChain ? (
                    <NativeBatchReview
                      actions={nativeBatchReview.actions}
                      tokens={nativeBatchReview.tokens}
                      contractCalls={nativeBatchReview.contractCalls}
                      proposal={proposal}
                      total={nativeBatchReview.total}
                      currency={proposalChain}
                    />
                  ) : tokenReview?.hash === proposal.safeTxHash ? (
                    <TokenTransferReview
                      snapshot={tokenReview.snapshot}
                      recipient={tokenReview.recipient}
                      baseUnits={tokenReview.baseUnits}
                    />
                  ) : (
                    explanation && (
                      <TransactionExplanation
                        key={explanation.safeTxHash}
                        rootDelegateRiskVisible={proposal.transaction.operation === 1}
                        batchOverview={
                          embeddedBatchOverview && transactionAnalysis
                            ? (render) => (
                                <TransactionIntentActions
                                  analysis={transactionAnalysis}
                                  nestedEvidence={nestedReview.evidence}
                                  currency={proposalChain}
                                  embeddedBatch
                                  renderBatch={render}
                                />
                              )
                            : undefined
                        }
                        compact
                        explanation={explanation}
                        nestedEvidence={nestedReview.evidence}
                        onNestedContract={nestedReview.recordContract}
                        nativeCurrency={proposalChain}
                        observedTokenAmount={observedTokenAmount}
                        frozenContractEvidence={
                          contractReview?.hash === proposal.safeTxHash &&
                          contractReview.chainId === proposal.chainId &&
                          contractReview.target === proposal.transaction.to &&
                          contractReview.data === proposal.transaction.data
                            ? contractReview.evidence
                            : undefined
                        }
                      />
                    )
                  )}
                  {nativeBatchReview?.hash === proposal.safeTxHash && batchDraft.source && (
                    <p className="review-source-note" data-testid="batch-review-source">
                      Builder file: {batchDraft.source.metadata.name} ·{" "}
                      {batchDraft.source.edited ? "draft edited" : "original actions"} · original
                      checksum {batchDraft.source.metadata.checksum}. Source labels and integrity
                      establish neither behavior nor approval authority.
                    </p>
                  )}
                  {builderReview?.hash === proposal.safeTxHash && (
                    <SafeBuilderProvenance source={builderReview.source} />
                  )}
                  {requiresNativeBatchRuntime(proposal) && nativeBatchProof && (
                    <NativeBatchProof proof={nativeBatchProof} />
                  )}
                  {activityReview?.hash === proposal.safeTxHash && (
                    <p
                      className="review-source-note"
                      data-testid="activity-source-refresh"
                      title={`Source observation: ${activityReview.retrievedAt}. Original retained snapshot: ${activityReview.retainedAt}. Source records do not establish current owner quorum.`}
                    >
                      {activityReview.sourceRefresh === "ok"
                        ? "Source approvals refreshed. Source history is unverified."
                        : "Source refresh unavailable. Reviewing a retained snapshot; it may be stale."}
                    </p>
                  )}
                  {proposal.transaction.operation === 1 && (
                    <p
                      className="delegate-note review-risk-note"
                      data-testid="review-delegate-warning"
                    >
                      Delegatecall runs target code using the Safe’s storage. The raw value is not a
                      separate native transfer. Review its target and complete calldata before
                      approving.
                    </p>
                  )}
                  {(proposal.transaction.safeTxGas !== "0" ||
                    proposal.transaction.baseGas !== "0" ||
                    proposal.transaction.gasPrice !== "0" ||
                    proposal.transaction.gasToken !== zeroAddress ||
                    proposal.transaction.refundReceiver !== zeroAddress) && (
                    <p className="review-risk-note" data-testid="review-refund-warning">
                      Custom gas or refund settings.{" "}
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => {
                          const details = transactionDataElement.current;
                          if (!details) return;
                          details.open = true;
                          const summary = details.querySelector("summary");
                          summary?.focus();
                          summary?.scrollIntoView({ block: "center" });
                        }}
                      >
                        Review transaction data
                      </button>
                    </p>
                  )}
                  <div className="proposal-hash">
                    <div className="proposal-hash-heading">
                      <span className="eyebrow">SAFE TRANSACTION HASH</span>
                    </div>
                    <code
                      className="transaction-copy-value"
                      data-testid="proposal-hash"
                      tabIndex={0}
                      aria-label="Safe transaction hash. Select exact value to copy."
                      onFocus={(event) => selectExactValue(event.currentTarget)}
                      onClick={(event) => selectExactValue(event.currentTarget)}
                    >
                      {proposal.safeTxHash}
                    </code>
                  </div>
                  <details
                    key={`transaction-data:${proposal.safeTxHash}`}
                    ref={transactionDataElement}
                    className="disclosure review-transaction-data"
                    data-testid="transaction-data-disclosure"
                  >
                    <summary>
                      Transaction data{" "}
                      <span className="disclosure-meta">All signed fields and proposal file</span>
                    </summary>
                    {activityReview?.hash === proposal.safeTxHash && (
                      <p className="message" data-testid="imported-activity-review">
                        Imported from Safe Transaction Service at {activityReview.retrievedAt}.
                        Original retained snapshot: {activityReview.retainedAt}; unchanged. Source
                        history is unverified. Compatible approvals were checked locally:{" "}
                        {activityReview.invalidApprovals} invalid and{" "}
                        {activityReview.unsupportedApprovals} unsupported records omitted. Current
                        owner eligibility and nonce are checked separately.
                      </p>
                    )}
                    {retainedReview?.evidence.proposal.safeTxHash === proposal.safeTxHash && (
                      <details className="disclosure" data-testid="retained-review-evidence">
                        <summary>
                          Retained source observations ·{" "}
                          {retainedReview.evidence.observations.length}
                          {retainedReview.evidence.nextOffset !== null ? " · Partial view" : ""}
                        </summary>
                        <p>
                          Source execution claims are unverified. Local EOA recovery omitted{" "}
                          {retainedReview.invalidApprovals} invalid and{" "}
                          {retainedReview.unsupportedApprovals} unsupported records. Current owner
                          eligibility and nonce are checked separately.
                        </p>
                        <pre className="retained-import-json">
                          {JSON.stringify(retainedReview.evidence.observations, null, 2)}
                        </pre>
                      </details>
                    )}
                    <TransactionFields proposal={proposal} showDelegateWarning={false} />
                    <div className="review-file-actions">
                      <button
                        className="text-button"
                        data-testid="export-proposal"
                        type="button"
                        onClick={() =>
                          downloadJson(
                            `safu-proposal-${proposal.safeTxHash.slice(2, 10)}.json`,
                            proposal,
                          )
                        }
                      >
                        Download proposal <Icon name="arrowDown" />
                      </button>
                    </div>
                    <p className="field-note">
                      Send the proposal file to another owner; they can open it in Safu and return
                      an approval file. Download collected approvals before leaving this review;
                      they are kept only in this tab and cleared on navigation.
                    </p>
                  </details>
                </div>
                <aside
                  className="review-actions"
                  aria-label="Transaction approvals and execution"
                  data-testid="review-actions"
                >
                  {quorumCollected ? recoveryPanel : null}
                  <section className="review-approvals" aria-labelledby="review-approvals-heading">
                    <div className="review-approvals-heading">
                      <h2 id="review-approvals-heading">Approvals</h2>
                      <span
                        className="badge badge-numeric"
                        role="group"
                        data-testid="approval-count"
                        aria-label={
                          governancePolicyChanged
                            ? `Retained approvals for the previous Settings request: ${retainedApprovals.length}`
                            : matchingInspection
                              ? `Collected current-owner approvals: ${executionSignatures.length}; required: ${matchingInspection.threshold}`
                              : "Current owner approvals and threshold unknown"
                        }
                      >
                        {governancePolicyChanged
                          ? `${retainedApprovals.length} retained`
                          : matchingInspection
                            ? `${executionSignatures.length} / ${matchingInspection.threshold}`
                            : "Unknown"}
                      </span>
                      <button
                        className={`${accountCheckNeedsAttention ? "button button-dark" : "icon-button"} review-account-refresh`}
                        data-testid="review-account-refresh"
                        data-remedy={accountCheckNeedsAttention}
                        type="button"
                        aria-label="Refresh account check"
                        title="Refresh account check"
                        aria-disabled={busy}
                        aria-busy={pending === "inspection"}
                        onClick={() => {
                          if (!busy) void inspect(proposal);
                        }}
                      >
                        <Icon name="refresh" />
                        <span className={accountCheckNeedsAttention ? undefined : "sr-only"}>
                          {pending === "inspection" ? "Checking account…" : "Refresh account check"}
                        </span>
                      </button>
                    </div>
                    {governancePolicyChanged ? (
                      <>
                        <p
                          className="inline-error"
                          role="alert"
                          data-testid="governance-policy-changed"
                        >
                          {governancePolicyChangedMessage}
                        </p>
                        <button
                          className="button button-dark full-width"
                          type="button"
                          data-testid="governance-return-settings"
                          disabled={busy || walletBusy || collectingApprovals}
                          onClick={(event) => {
                            event.currentTarget.focus();
                            requestReviewExit({ kind: "account", section: "settings" });
                          }}
                        >
                          Back to Settings <Icon name="arrowRight" />
                        </button>
                      </>
                    ) : (
                      <>
                        <p className="review-approval-status" data-testid="review-approval-status">
                          {reviewReadiness}
                        </p>
                        {quorumCollected ? executionPanel : ownerPanel}
                      </>
                    )}
                    {collectionPanel}
                  </section>
                  <TransactionTimeline
                    compact
                    input={{
                      proposal,
                      source: activityReview,
                      checkedApprovals: retainedApprovals,
                      ownApproval: signature,
                      currentOwners: matchingInspection?.owners,
                      submission,
                      now: Date.now(),
                    }}
                  />
                  {!quorumCollected ? recoveryPanel : null}
                  {quorumCollected && !governancePolicyChanged ? ownerPanel : null}
                </aside>
                <section
                  className="review-secondary"
                  aria-label="Approval files and sharing"
                  data-testid="review-secondary"
                >
                  {!quorumCollected && !governancePolicyChanged ? executionPanel : null}
                  {publications.controls}
                </section>
                {matchingInspection && (
                  <div className="review-preview">
                    <DraftSimulation
                      key={`${proposal.chainId}:${proposal.safe}:${proposal.safeTxHash}:${matchingInspection.blockNumber}:${matchingInspection.threshold}:${matchingInspection.nonce}:${matchingInspection.owners.join(":")}`}
                      proposal={proposal}
                      owners={matchingInspection.owners}
                      currentNonce={matchingInspection.nonce}
                      busy={busy}
                      secondary
                    />
                  </div>
                )}
              </div>
            </section>
          ) : null}
        </main>
      </div>
    </div>
  );
}
