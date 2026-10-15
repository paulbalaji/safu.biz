import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  type ConfiguredChains,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
  type SafeProposal,
  type SafeStateSnapshot,
} from "@safu/core";
import { formatUnits } from "viem";
import { api, AppError, MAX_JSON_BYTES } from "./api.js";
import {
  callProposal,
  downloadJson,
  importProposal,
  safeAddress,
  type CallDraft,
} from "./proposals.js";
import {
  injectedProvider,
  signOwnerProposal,
  walletIdentity,
  walletMessage,
  type WalletIdentity,
} from "./wallet.js";

type Pending = "safe" | "inspection" | "wallet" | "signature";
const initialDraft: CallDraft = { to: "", amount: "0", data: "0x" };
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
const actionLabels: Record<Pending, string> = {
  safe: "Reading the Safe…",
  inspection: "Checking the transaction…",
  wallet: "Connecting your wallet…",
  signature: "Checking account state and waiting for your wallet…",
};

export function App() {
  const [chains, setChains] = useState<ConfiguredChains["chains"]>([]);
  const [chainsLoading, setChainsLoading] = useState(true);
  const [chainId, setChainId] = useState("");
  const [address, setAddress] = useState("");
  const [safe, setSafe] = useState<SafeStateSnapshot>();
  const [draft, setDraft] = useState<CallDraft>(initialDraft);
  const [proposal, setProposal] = useState<SafeProposal>();
  const [inspection, setInspection] = useState<ProposalInspectionSnapshot>();
  const [wallet, setWallet] = useState<WalletIdentity>();
  const [signature, setSignature] = useState<OwnerSignature>();
  const [mode, setMode] = useState<"compose" | "import">("compose");
  const [importText, setImportText] = useState("");
  const [pending, setPending] = useState<Pending>();
  const [walletBusy, setWalletBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [feedback, setFeedback] = useState<string>();
  const revision = useRef(0);
  const scopeRevision = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const walletRequestOpen = useRef(false);
  const provider = injectedProvider();

  const invalidate = useCallback((scopeChanged = false) => {
    revision.current++;
    if (scopeChanged) scopeRevision.current++;
    controller.current?.abort();
    setSignature(undefined);
    setPending(undefined);
    setError(undefined);
    setFeedback(undefined);
    return revision.current;
  }, []);

  function requestSignal() {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    return AbortSignal.any([next.signal, AbortSignal.timeout(25_000)]);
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
        setError(
          failure instanceof AppError
            ? failure.message
            : "Could not load networks. Refresh and try again.",
        );
        setChainsLoading(false);
      });
    return () => {
      control.abort();
      controller.current?.abort();
      revision.current++;
      scopeRevision.current++;
    };
  }, []);

  useEffect(() => {
    if (!provider || typeof provider.on !== "function") return;
    const changed = () => {
      invalidate();
      setWallet(undefined);
      setFeedback("Wallet changed. Reconnect the current owner account before signing.");
    };
    provider.on("accountsChanged", changed);
    provider.on("chainChanged", changed);
    provider.on("disconnect", changed);
    return () => {
      if (typeof provider.removeListener === "function") {
        provider.removeListener("accountsChanged", changed);
        provider.removeListener("chainChanged", changed);
        provider.removeListener("disconnect", changed);
      }
    };
  }, [provider, invalidate]);

  function changeAccount(nextChain: string, nextAddress: string) {
    invalidate(true);
    setChainId(nextChain);
    setAddress(nextAddress);
    setSafe(undefined);
    setProposal(undefined);
    setInspection(undefined);
  }
  function changeDraft(next: CallDraft) {
    invalidate(true);
    setDraft(next);
    setProposal(undefined);
    setInspection(undefined);
  }
  function changeMode(next: "compose" | "import") {
    invalidate(true);
    setMode(next);
    setProposal(undefined);
    setInspection(undefined);
  }

  async function loadSafe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = invalidate(true);
    setSafe(undefined);
    setProposal(undefined);
    setInspection(undefined);
    setPending("safe");
    try {
      let normalized: string;
      try {
        normalized = safeAddress(address);
      } catch {
        throw new AppError(
          "Enter a valid Safe address. Mixed-case addresses need the correct checksum.",
        );
      }
      const selected = chains.find((chain) => chain.chainId === Number(chainId));
      if (!selected) throw new AppError("Choose a configured network first.");
      const result = await api.safe(selected.chainId, normalized, requestSignal());
      if (token !== revision.current) return;
      if (result.chainId !== selected.chainId || result.safe !== normalized)
        throw new AppError("The returned account does not match the Safe you requested.");
      setSafe(result);
      setAddress(result.safe);
      setFeedback("Safe loaded. Prepare a transaction or import a proposal file.");
    } catch (failure) {
      if (token === revision.current)
        setError(
          failure instanceof AppError ? failure.message : "Could not read this Safe. Try again.",
        );
    } finally {
      if (token === revision.current) setPending(undefined);
    }
  }

  async function inspect(next: SafeProposal) {
    const token = invalidate(true);
    setProposal(next);
    setInspection(undefined);
    setPending("inspection");
    try {
      const state = await api.inspect(next, requestSignal());
      if (token !== revision.current) return;
      if (
        state.safe !== next.safe ||
        state.chainId !== next.chainId ||
        state.contractHash !== next.safeTxHash
      )
        throw new AppError("The account check does not match this transaction.");
      setSafe(state);
      setInspection(state);
      setChainId(String(next.chainId));
      setAddress(next.safe);
      setFeedback(
        state.nonceMatches
          ? "Transaction checked against the Safe. Review all fields before approval."
          : `Nonce conflict: proposal ${next.transaction.nonce}, current Safe ${state.nonce}. Prepare a new proposal.`,
      );
    } catch (failure) {
      if (token === revision.current)
        setError(
          failure instanceof AppError
            ? failure.message
            : "Could not inspect this transaction. Try again.",
        );
    } finally {
      if (token === revision.current) setPending(undefined);
    }
  }

  function compose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!safe || !selectedChain) return;
    try {
      const next = callProposal(safe, draft, selectedChain);
      void inspect(next);
    } catch (failure) {
      invalidate(true);
      setError(failure instanceof AppError ? failure.message : "Check the transaction fields.");
    }
  }

  function importJson(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const next = importProposal(importText);
      if (!chains.some((chain) => chain.chainId === next.chainId))
        throw new AppError("This proposal’s network is not configured in Safu.");
      setChainId(String(next.chainId));
      setAddress(next.safe);
      setSafe(undefined);
      void inspect(next);
    } catch (failure) {
      invalidate(true);
      setProposal(undefined);
      setInspection(undefined);
      setError(failure instanceof AppError ? failure.message : "Could not import this proposal.");
    }
  }

  async function readFile(file: File | undefined) {
    if (!file) return;
    const token = invalidate(true);
    setProposal(undefined);
    setInspection(undefined);
    setImportText("");
    if (file.size > MAX_JSON_BYTES) {
      setError("Proposal files must be 1 MiB or smaller.");
      return;
    }
    try {
      const text = await file.text();
      if (token === revision.current) setImportText(text);
    } catch {
      if (token === revision.current)
        setError("Could not read this file. Choose a JSON proposal file.");
    }
  }

  async function connectWallet() {
    if (!provider) {
      setError("No injected wallet found. Open this app in a browser with an Ethereum wallet.");
      return;
    }
    if (!safe || walletRequestOpen.current) return;
    const target = safe;
    const scope = scopeRevision.current;
    invalidate();
    setPending("wallet");
    walletRequestOpen.current = true;
    setWalletBusy(true);
    let token: number | undefined;
    try {
      await provider.request({ method: "eth_requestAccounts" });
      if (scope !== scopeRevision.current) return;
      // Initial wallet permission may emit accountsChanged. Read the actual identity afterward.
      token = revision.current;
      const connected = await walletIdentity(provider);
      if (scope !== scopeRevision.current || token !== revision.current) return;
      if (connected.chainId !== target.chainId)
        throw new AppError(
          `Switch your wallet to chain ${target.chainId}, then reconnect. Safu will not switch networks automatically.`,
        );
      const state = await api.safe(target.chainId, target.safe, requestSignal());
      const current = await walletIdentity(provider);
      if (scope !== scopeRevision.current || token !== revision.current) return;
      if (state.safe !== target.safe || state.chainId !== target.chainId)
        throw new AppError("The account check does not match the selected Safe.");
      if (current.account !== connected.account || current.chainId !== connected.chainId)
        throw new AppError("The wallet account or network changed. Connect again.");
      if (!state.owners.includes(connected.account))
        throw new AppError(
          "The connected account is not a current owner of this Safe. Choose an owner in your wallet.",
        );
      setSafe(state);
      setWallet(connected);
      setFeedback("Owner wallet connected. Signing will recheck the account state.");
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

  async function sign() {
    if (!provider || !proposal || !wallet || walletRequestOpen.current) return;
    const token = invalidate();
    setPending("signature");
    walletRequestOpen.current = true;
    setWalletBusy(true);
    try {
      const result = await signOwnerProposal({
        provider,
        proposal,
        wallet,
        inspect: () => api.inspect(proposal, requestSignal()),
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

  const selectedChain = chains.find((chain) => chain.chainId === Number(chainId));
  const proposalChain = chains.find((chain) => chain.chainId === proposal?.chainId);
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
    pending !== undefined ||
    inspection?.nonceMatches === false;
  const busy = pending !== undefined;

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="app-header">
        <a className="brand" href="https://safu.biz/">
          <img src="/favicon.svg" alt="" width="29" height="29" />
          safu<span>.</span>
        </a>
        <div className="header-location">TRANSACTION WORKSPACE</div>
        <a className="about-link" href="https://safu.biz/security/">
          Security <span aria-hidden="true">↗</span>
        </a>
        <button
          className="wallet-button"
          type="button"
          data-testid="connect-wallet"
          onClick={() => void connectWallet()}
          disabled={!safe || walletBusy || busy}
        >
          {wallet ? short(wallet.account) : "Connect wallet"}
          <span
            className={wallet ? "connection-dot connected" : "connection-dot"}
            aria-hidden="true"
          />
        </button>
      </header>
      <div className="project-note">
        <span className="note-dot" aria-hidden="true" />
        Portable proposal files
        <span className="note-divider" />
        Onchain coordination is planned.
      </div>
      <main id="main" className="workspace">
        <div className="workspace-heading">
          <div>
            <p className="eyebrow">SAFE TRANSACTIONS</p>
            <h1>Prepare a transaction</h1>
          </div>
          <span className="scope-tag">EOA OWNER APPROVAL</span>
        </div>
        {error && (
          <div className="message error-message" role="alert" data-testid="app-error">
            <span aria-hidden="true">!</span>
            <p>{error}</p>
          </div>
        )}
        <div
          role="status"
          aria-live="polite"
          className={`status-message${pending || feedback ? " visible" : ""}`}
          data-testid="status-message"
        >
          {pending ? actionLabels[pending] : (feedback ?? "")}
        </div>
        <div className="workspace-grid">
          <aside className="account-column" aria-label="Safe account">
            <section className="panel account-panel">
              <div className="panel-heading">
                <span className="section-index">01</span>
                <h2>Safe account</h2>
              </div>
              <form onSubmit={(event) => void loadSafe(event)}>
                <label htmlFor="chain">Network</label>
                <select
                  id="chain"
                  data-testid="chain-select"
                  value={chainId}
                  onChange={(event) => changeAccount(event.target.value, address)}
                  disabled={chainsLoading || chains.length === 0}
                >
                  <option value="" disabled>
                    {chainsLoading ? "Loading networks…" : "Choose a network"}
                  </option>
                  {chains.map((chain) => (
                    <option key={chain.chainId} value={chain.chainId}>
                      {chain.name} ({chain.chainId})
                    </option>
                  ))}
                </select>
                {!chainsLoading && chains.length === 0 && (
                  <p className="field-note">No networks are configured for this application.</p>
                )}
                <label htmlFor="safe-address">Safe address</label>
                <input
                  id="safe-address"
                  data-testid="safe-address"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="0x…"
                  value={address}
                  onChange={(event) => changeAccount(chainId, event.target.value)}
                />
                <button
                  className="button button-dark full-width"
                  type="submit"
                  data-testid="load-safe"
                  disabled={busy || chainsLoading || !chainId || !address}
                >
                  Load Safe <span aria-hidden="true">→</span>
                </button>
              </form>
            </section>
            {safe ? (
              <section className="panel safe-state">
                <div className="loaded-heading">
                  <span className="state-icon" aria-hidden="true">
                    S
                  </span>
                  <div>
                    <h2>Safe {safe.version}</h2>
                    <p>{selectedChain?.name ?? `Chain ${safe.chainId}`}</p>
                  </div>
                  <span className="state-badge">Loaded</span>
                </div>
                <code className="safe-full-address">{safe.safe}</code>
                <dl className="state-metrics">
                  <div>
                    <dt>Threshold</dt>
                    <dd>
                      {safe.threshold} <span>of {safe.owners.length}</span>
                    </dd>
                  </div>
                  <div>
                    <dt>Current nonce</dt>
                    <dd data-testid="safe-nonce">{safe.nonce}</dd>
                  </div>
                </dl>
                <div className="owner-heading">
                  <h3>Owners</h3>
                  <span>{safe.owners.length}</span>
                </div>
                <ol className="owners-list">
                  {safe.owners.map((owner, index) => (
                    <li key={owner}>
                      <span className="owner-avatar" aria-hidden="true">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <code>{owner}</code>
                      {wallet?.account === owner && <span className="you-label">YOU</span>}
                    </li>
                  ))}
                </ol>
                <div className="block-evidence">
                  CHECKED AT BLOCK <strong>{safe.blockNumber}</strong>
                </div>
                <p className="field-note">
                  Account state is checked again before signing. Loading a Safe does not change its
                  owners or threshold.
                </p>
              </section>
            ) : (
              <div className="account-empty">
                <span aria-hidden="true">↳</span>
                <p>Load a Safe to read its current owners, threshold, and nonce.</p>
              </div>
            )}
          </aside>
          <div className="transaction-column">
            <section className="panel compose-panel">
              <div className="panel-heading">
                <span className="section-index">02</span>
                <h2>Transaction</h2>
                <div className="mode-switch" role="group" aria-label="Transaction source">
                  <button
                    type="button"
                    aria-pressed={mode === "compose"}
                    onClick={() => changeMode("compose")}
                  >
                    Compose
                  </button>
                  <button
                    type="button"
                    aria-pressed={mode === "import"}
                    onClick={() => changeMode("import")}
                  >
                    Import
                  </button>
                </div>
              </div>
              {mode === "compose" ? (
                <form onSubmit={compose}>
                  <div className="composer-fields">
                    <div className="recipient-field">
                      <label htmlFor="transaction-to">Recipient</label>
                      <input
                        id="transaction-to"
                        data-testid="transaction-to"
                        placeholder="0x…"
                        autoComplete="off"
                        spellCheck={false}
                        value={draft.to}
                        onChange={(event) => changeDraft({ ...draft, to: event.target.value })}
                        disabled={!safe}
                      />
                    </div>
                    <div>
                      <label htmlFor="transaction-value">
                        Amount{selectedChain ? ` (${selectedChain.nativeCurrencySymbol})` : ""}
                      </label>
                      <input
                        id="transaction-value"
                        data-testid="transaction-value"
                        inputMode="decimal"
                        autoComplete="off"
                        value={draft.amount}
                        onChange={(event) => changeDraft({ ...draft, amount: event.target.value })}
                        disabled={!safe}
                      />
                    </div>
                    <div className="nonce-field">
                      <label htmlFor="transaction-nonce">Nonce</label>
                      <input
                        id="transaction-nonce"
                        data-testid="transaction-nonce"
                        value={safe?.nonce ?? ""}
                        readOnly
                        placeholder="Load Safe"
                      />
                    </div>
                    <div className="calldata-field">
                      <label htmlFor="transaction-data">
                        Calldata <span>RAW HEX</span>
                      </label>
                      <textarea
                        id="transaction-data"
                        data-testid="transaction-data"
                        rows={3}
                        spellCheck={false}
                        value={draft.data}
                        onChange={(event) => changeDraft({ ...draft, data: event.target.value })}
                        disabled={!safe}
                        maxLength={262146}
                      />
                    </div>
                  </div>
                  <div className="form-bottom">
                    <p className="field-note">
                      CALL operation. Gas and refund fields are zero. Import a complete proposal to
                      use other signed fields.
                    </p>
                    <button
                      className="button button-dark"
                      data-testid="compose-proposal"
                      type="submit"
                      disabled={!safe || busy}
                    >
                      Review transaction <span aria-hidden="true">→</span>
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={importJson}>
                  <div className="import-heading">
                    <label htmlFor="proposal-import">Canonical proposal JSON</label>
                    <label className="file-picker" htmlFor="proposal-file">
                      Choose file <span aria-hidden="true">↗</span>
                    </label>
                    <input
                      className="file-input"
                      id="proposal-file"
                      data-testid="proposal-file"
                      type="file"
                      accept=".json,application/json"
                      onChange={(event) => void readFile(event.target.files?.[0])}
                    />
                  </div>
                  <textarea
                    id="proposal-import"
                    data-testid="proposal-import"
                    className="json-input"
                    maxLength={MAX_JSON_BYTES}
                    rows={8}
                    spellCheck={false}
                    value={importText}
                    onChange={(event) => {
                      invalidate(true);
                      setImportText(event.target.value);
                      setProposal(undefined);
                      setInspection(undefined);
                    }}
                    placeholder={'{ "schemaVersion": "safu.proposal.v1", … }'}
                  />
                  <div className="form-bottom">
                    <p className="field-note">
                      All signed fields are preserved. Files up to 1 MiB.
                    </p>
                    <button
                      className="button button-dark"
                      data-testid="import-proposal"
                      type="submit"
                      disabled={busy || !importText || chainsLoading}
                    >
                      Import proposal <span aria-hidden="true">→</span>
                    </button>
                  </div>
                </form>
              )}
            </section>
            {proposal ? (
              <section
                className="panel review-panel"
                data-testid="transaction-review"
                aria-labelledby="review-title"
              >
                <div className="panel-heading">
                  <span className="section-index">03</span>
                  <h2 id="review-title">Review & approve</h2>
                  <span
                    className={`inspection-badge${inspection?.nonceMatches === false ? " conflict" : ""}`}
                  >
                    {inspection
                      ? inspection.nonceMatches
                        ? "Hash checked"
                        : "Nonce conflict"
                      : "Check required"}
                  </span>
                </div>
                <div className="proposal-context">
                  <div>
                    <span>CHAIN</span>
                    <strong>
                      {chains.find((chain) => chain.chainId === proposal.chainId)?.name ??
                        "Network"}{" "}
                      <code>{proposal.chainId}</code>
                    </strong>
                  </div>
                  <div>
                    <span>SAFE</span>
                    <code>{proposal.safe}</code>
                  </div>
                </div>
                <div className="hash-field">
                  <span>SAFE TRANSACTION HASH</span>
                  <code data-testid="proposal-hash">{proposal.safeTxHash}</code>
                </div>
                <div className="transaction-details">
                  <dl className="signed-fields">
                    <div className="wide-field">
                      <dt>
                        Recipient <span>to</span>
                      </dt>
                      <dd data-testid="review-to">{proposal.transaction.to}</dd>
                    </div>
                    <div>
                      <dt>
                        Value <span>wei</span>
                      </dt>
                      <dd data-testid="review-value">
                        {proposal.transaction.value}
                        {proposalChain && (
                          <small>
                            {formatUnits(
                              BigInt(proposal.transaction.value),
                              proposalChain.nativeCurrencyDecimals,
                            )}{" "}
                            {proposalChain.nativeCurrencySymbol}
                          </small>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Operation</dt>
                      <dd data-testid="review-operation">
                        {proposal.transaction.operation}{" "}
                        <small>
                          {proposal.transaction.operation === 0 ? "CALL" : "DELEGATECALL"}
                        </small>
                      </dd>
                    </div>
                    <div>
                      <dt>Nonce</dt>
                      <dd data-testid="review-nonce">{proposal.transaction.nonce}</dd>
                    </div>
                    <div>
                      <dt>
                        Safe transaction gas <span>safeTxGas</span>
                      </dt>
                      <dd data-testid="review-safeTxGas">{proposal.transaction.safeTxGas}</dd>
                    </div>
                    <div>
                      <dt>
                        Base gas <span>baseGas</span>
                      </dt>
                      <dd data-testid="review-baseGas">{proposal.transaction.baseGas}</dd>
                    </div>
                    <div>
                      <dt>
                        Gas price <span>gasPrice</span>
                      </dt>
                      <dd data-testid="review-gasPrice">{proposal.transaction.gasPrice}</dd>
                    </div>
                    <div className="wide-field">
                      <dt>
                        Gas token <span>gasToken</span>
                      </dt>
                      <dd data-testid="review-gasToken">{proposal.transaction.gasToken}</dd>
                    </div>
                    <div className="wide-field">
                      <dt>
                        Refund receiver <span>refundReceiver</span>
                      </dt>
                      <dd data-testid="review-refundReceiver">
                        {proposal.transaction.refundReceiver}
                      </dd>
                    </div>
                  </dl>
                  <label className="review-data-label" htmlFor="review-data">
                    Calldata <span>data · {(proposal.transaction.data.length - 2) / 2} bytes</span>
                  </label>
                  <textarea
                    id="review-data"
                    data-testid="review-data"
                    value={proposal.transaction.data}
                    readOnly
                    rows={4}
                    spellCheck={false}
                  />
                  {proposal.transaction.operation === 1 && (
                    <p className="delegate-note">
                      Delegatecall runs target code in the Safe’s storage context. Review the target
                      and complete calldata carefully.
                    </p>
                  )}
                </div>
                <div className="review-actions">
                  <button
                    className="button button-light"
                    type="button"
                    onClick={() => void inspect(proposal)}
                    disabled={busy}
                  >
                    Refresh account check
                  </button>
                  <button
                    className="button button-light"
                    type="button"
                    data-testid="export-proposal"
                    onClick={() =>
                      downloadJson(
                        `safu-proposal-${proposal.safeTxHash.slice(2, 10)}.json`,
                        proposal,
                      )
                    }
                  >
                    Export proposal <span aria-hidden="true">↓</span>
                  </button>
                </div>
                <div className="approval-area">
                  <div className="approval-caption">
                    <span className="eyebrow">OWNER APPROVAL</span>
                    <p>
                      {wallet
                        ? `Connected ${short(wallet.account)}`
                        : "Connect a current owner wallet to approve."}
                    </p>
                  </div>
                  {walletWrongChain && (
                    <p className="inline-error">The wallet network does not match this proposal.</p>
                  )}
                  {walletNotOwner && (
                    <p className="inline-error">This wallet account is not a current Safe owner.</p>
                  )}
                  <div className="approval-bottom">
                    <p>
                      Safu rechecks the current nonce, owners, and hash before requesting an EIP-712
                      signature. Signing does not execute a transaction.
                    </p>
                    <button
                      className="button button-dark"
                      type="button"
                      data-testid="sign-proposal"
                      disabled={signBlocked}
                      onClick={() => void sign()}
                    >
                      Sign proposal <span aria-hidden="true">↗</span>
                    </button>
                  </div>
                  {walletBusy && pending === undefined && (
                    <p className="field-note">
                      A previous wallet request is still open. Complete or reject it before starting
                      another.
                    </p>
                  )}
                  {signature && (
                    <div className="signature-result">
                      <div>
                        <span className="connection-dot connected" aria-hidden="true" />
                        <strong>Owner signature verified</strong>
                        <span>1 / {safe?.threshold ?? "?"} required approvals</span>
                      </div>
                      <textarea
                        data-testid="signature-output"
                        aria-label="Verified owner signature JSON"
                        readOnly
                        rows={5}
                        value={JSON.stringify([signature], null, 2)}
                      />
                      <button
                        className="button button-light"
                        data-testid="export-signature"
                        type="button"
                        onClick={() =>
                          downloadJson(`safu-approval-${proposal.safeTxHash.slice(2, 10)}.json`, [
                            signature,
                          ])
                        }
                      >
                        Export owner signature <span aria-hidden="true">↓</span>
                      </button>
                    </div>
                  )}
                </div>
              </section>
            ) : (
              <section className="review-empty">
                <span className="empty-transaction" aria-hidden="true">
                  <span></span>
                  <span></span>
                  <span></span>
                </span>
                <h2>Review the exact transaction</h2>
                <p>
                  Your complete signed fields and transaction hash will appear here before approval.
                </p>
                <div>
                  <span>PROPOSAL</span>
                  <span aria-hidden="true">→</span>
                  <span>REVIEW</span>
                  <span aria-hidden="true">→</span>
                  <span>OWNER SIGNATURE</span>
                </div>
              </section>
            )}
          </div>
        </div>
      </main>
      <footer className="app-footer">
        <span>Proposal and approval files</span>
        <a href="https://safu.biz/">
          About Safu <span aria-hidden="true">↗</span>
        </a>
      </footer>
    </div>
  );
}
