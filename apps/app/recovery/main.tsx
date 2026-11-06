import { useEffect, useRef, useState, type MouseEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  recoverOffline,
  readRecoveryFile,
  MAX_RECOVERY_BYTES,
  type OfflineRecovery,
  createRecoveryHandoff,
} from "./input.js";
import { inspectIndependent, type IndependentObservation } from "./rpc.js";
import { download } from "./download.js";
import { PublicationDiscovery } from "./discovery.js";
import "./style.css";

type RecoveryStep = "file" | "rpc";

function Recovery() {
  const [text, setText] = useState("");
  const [rpc, setRpc] = useState("");
  const [recovered, setRecovered] = useState<OfflineRecovery>();
  const [observation, setObservation] = useState<IndependentObservation>();
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("No file opened. No network requests made.");
  const [error, setError] = useState("");
  const [feedbackStep, setFeedbackStep] = useState<RecoveryStep>("file");
  const [theme, setTheme] = useState("dark");
  const [mode, setMode] = useState<"file" | "discovery">("file");
  const inputField = useRef<HTMLTextAreaElement>(null);
  const operation = useRef<AbortController | undefined>(undefined);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const operationControl = useRef<HTMLInputElement | HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLInputElement | HTMLButtonElement>(null);

  useEffect(() => {
    const stop = () => operation.current?.abort();
    window.addEventListener("pagehide", stop);
    return () => {
      stop();
      window.removeEventListener("pagehide", stop);
    };
  }, []);

  useEffect(() => {
    if (!busy && restoreFocus.current) {
      const target = restoreFocus.current;
      restoreFocus.current = null;
      if (document.activeElement === document.body && target.isConnected && !target.disabled)
        target.focus();
    }
  }, [busy]);

  useEffect(() => {
    if (recovered) resultHeading.current?.focus();
  }, [recovered]);

  function cancel(event?: MouseEvent<HTMLButtonElement>) {
    restoreFocus.current =
      event && document.activeElement === event.currentTarget ? operationControl.current : null;
    operation.current?.abort();
    operation.current = undefined;
    setBusy("");
    setObservation(undefined);
    setStatus("Cancelled. No further reads will start; late results are discarded.");
  }

  async function run(
    step: RecoveryStep,
    label: string,
    control: HTMLInputElement | HTMLButtonElement,
    work: (signal: AbortSignal) => Promise<() => void>,
  ) {
    operationControl.current = control;
    restoreFocus.current = null;
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
    setFeedbackStep(step);
    setBusy(label);
    setError("");
    setObservation(undefined);
    try {
      const apply = await work(signal);
      signal.throwIfAborted();
      if (operation.current === controller) apply();
    } catch {
      if (operation.current === controller) {
        setError(
          signal.aborted
            ? "Operation timed out. No new result retained. Retry explicitly when ready."
            : "Could not complete this step. Check the file format/UTF-8 and 1 MiB limit, or the RPC endpoint, CORS, chain and supported Safe runtime. No new result retained.",
        );
        setStatus("Step failed. Offline evidence is not current authority.");
      }
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        setBusy("");
      }
    }
  }

  function replaceInput(value: string) {
    cancel();
    setFeedbackStep("file");
    setRecovered(undefined);
    setError("");
    if (
      value.length > MAX_RECOVERY_BYTES ||
      new TextEncoder().encode(value).byteLength > MAX_RECOVERY_BYTES
    ) {
      setError("Input exceeds 1 MiB. Previous text retained; no recovery result retained.");
      return;
    }
    setText(value);
    setStatus("Input changed. Review again; no network request made.");
  }

  const proposal = recovered?.proposal;
  const inspection = observation?.inspection;
  const currentApprovals =
    recovered?.approvals.filter((entry) => inspection?.owners.includes(entry.owner)) ?? [];

  function feedback(step: RecoveryStep) {
    const active = feedbackStep === step;
    return (
      <div id={`${step}-feedback`}>
        <div
          className="status"
          role="status"
          aria-live="polite"
          aria-label={step === "file" ? "File recovery status" : "Independent RPC status"}
        >
          {active ? busy || status : ""}
        </div>
        {active && error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <main data-theme={theme}>
      <div className="shell">
        <header>
          <span className="brand">
            safu<span>.</span>
          </span>
          <span className="badge">Independent recovery</span>
          <button
            className="quiet theme"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </button>
        </header>
        <section className="intro">
          <p className="eyebrow">LOCAL ASSETS · READ ONLY</p>
          <h1>
            Recover the transaction.
            <br />
            Keep the trust boundaries.
          </h1>
          <p>
            Review retained files or explicitly find published transactions, optionally starting
            from a shared link, without the Safu domain, coordinator or Safe Transaction Service.
            Nothing connects to a wallet, signs, publishes or executes.
          </p>
        </section>
        <div className="notice">
          <strong>Offline evidence is not current authority.</strong>
          <span>
            {" "}
            A valid hash or signature does not prove receipt inclusion, finality, execution or
            destination delivery.
          </span>
        </div>
        <nav className="actions recovery-method" aria-label="Recovery method">
          <button
            className={mode === "file" ? "" : "quiet"}
            aria-pressed={mode === "file"}
            onClick={() => {
              cancel();
              setMode("file");
            }}
          >
            Retained file
          </button>
          <button
            className={mode === "discovery" ? "" : "quiet"}
            aria-pressed={mode === "discovery"}
            onClick={() => {
              cancel();
              setMode("discovery");
            }}
          >
            Find publications
          </button>
        </nav>
        {mode === "discovery" ? (
          <PublicationDiscovery
            onOpen={(value) => {
              replaceInput(value);
              setMode("file");
              requestAnimationFrame(() => inputField.current?.focus());
            }}
          />
        ) : (
          <>
            <section className="panel" aria-labelledby="open-title">
              <div className="section-title">
                <span className="step">1</span>
                <h2 id="open-title">Open retained evidence</h2>
                <span className="tag">Offline</span>
              </div>
              <p>
                Canonical proposal, proposal + approvals handoff, or combined approval evidence.
                UTF-8 JSON, at most 1 MiB. Files stay in this tab.
              </p>
              <label htmlFor="file">Choose a JSON file</label>
              <input
                id="file"
                type="file"
                accept=".json,application/json"
                aria-describedby="file-feedback"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (!file) return;
                  setRecovered(undefined);
                  void run("file", "Reading file…", event.currentTarget, async (signal) => {
                    const value = await readRecoveryFile(file, signal);
                    return () => {
                      setText(value);
                      setStatus("File loaded. Review offline to validate it.");
                    };
                  });
                }}
              />
              <label htmlFor="evidence">Or paste JSON</label>
              <textarea
                id="evidence"
                ref={inputField}
                rows={5}
                spellCheck={false}
                autoComplete="off"
                value={text}
                onChange={(event) => replaceInput(event.target.value)}
                aria-describedby="input-help file-feedback"
              />
              <p id="input-help" className="muted">
                No original file? Find publications using an explicit independent RPC, known
                publishers and a bounded block range. Completely offline recovery still requires
                retained data.
              </p>
              <div className="actions">
                <button
                  disabled={Boolean(busy) || !text.trim()}
                  onClick={(event) => {
                    setRecovered(undefined);
                    void run("file", "Recovering offline…", event.currentTarget, async (signal) => {
                      const value = await recoverOffline(text, signal);
                      return () => {
                        setRecovered(value);
                        setStatus(
                          "Offline recovery complete. Chain history and current Safe state remain unverified.",
                        );
                      };
                    });
                  }}
                >
                  Review offline
                </button>
                <button className="quiet" onClick={() => replaceInput("")}>
                  Clear input
                </button>
                {busy && feedbackStep === "file" && (
                  <button className="quiet" onClick={cancel}>
                    Cancel
                  </button>
                )}
              </div>
            </section>
            {feedback("file")}
            {proposal && (
              <section className="panel" aria-labelledby="recovered-title">
                <div className="section-title">
                  <span className="step">✓</span>
                  <h2 id="recovered-title" ref={resultHeading} tabIndex={-1}>
                    Recovered transaction
                  </h2>
                  <span className="tag">History unverified</span>
                </div>
                <p>
                  Canonical hash checked locally. {recovered.approvals.length} EOA signature(s)
                  recovered; owner membership is unverified until an independent RPC check.
                </p>
                <dl className="fields">
                  <dt>Chain ID</dt>
                  <dd>{proposal.chainId}</dd>
                  <dt>Safe</dt>
                  <dd>{proposal.safe}</dd>
                  <dt>Safe transaction hash</dt>
                  <dd>{proposal.safeTxHash}</dd>
                  {Object.entries(proposal.transaction).map(([key, value]) => (
                    <div className="field" key={key}>
                      <dt>{key}</dt>
                      <dd tabIndex={key === "data" ? 0 : undefined}>{String(value)}</dd>
                    </div>
                  ))}
                </dl>
                <p className="muted">
                  Amounts and gas fields are exact integers, not formatted token amounts. Operation
                  0 is CALL; operation 1 is DELEGATECALL. Descriptions and calldata are untrusted.
                </p>
                <details>
                  <summary>Recovered EOA approvals</summary>
                  <pre>{JSON.stringify(recovered.approvals, null, 2)}</pre>
                </details>
                {recovered.recovery && (
                  <details>
                    <summary>Publication references — history unverified</summary>
                    <pre>{JSON.stringify(recovered.recovery.evidence.references, null, 2)}</pre>
                  </details>
                )}
                <div className="actions">
                  <button
                    className="quiet"
                    onClick={() => download(proposal, `safu-${proposal.safeTxHash}.json`)}
                  >
                    Download proposal
                  </button>
                  {recovered.recovery && (
                    <button
                      className="quiet"
                      onClick={() =>
                        download(recovered.recovery?.evidence, "safu-approval-evidence.json")
                      }
                    >
                      Download evidence
                    </button>
                  )}
                  {recovered.approvals.length > 0 && (
                    <button
                      className="quiet"
                      onClick={() =>
                        download(
                          createRecoveryHandoff(proposal, recovered.approvals),
                          "safu-proposal-approvals.json",
                        )
                      }
                    >
                      Download proposal + historical approvals
                    </button>
                  )}
                  {recovered.approvals.length > 0 && (
                    <button
                      className="quiet"
                      onClick={() =>
                        download(recovered.approvals, "safu-historical-approvals.json")
                      }
                    >
                      Download historical approvals
                    </button>
                  )}
                </div>
              </section>
            )}
            <section className="panel" aria-labelledby="rpc-title">
              <div className="section-title">
                <span className="step">2</span>
                <h2 id="rpc-title">Check an independent RPC</h2>
                <span className="tag">Optional network read</span>
              </div>
              {feedback("rpc")}
              <p>
                Use a trusted public or browser-safe endpoint with CORS support. Never paste a
                private service credential. The provider sees your IP, Safe and transaction fields.
                The URL stays in tab memory and is not included in downloads.
              </p>
              <label htmlFor="rpc">Independent RPC URL</label>
              <input
                id="rpc"
                maxLength={2048}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={rpc}
                placeholder="https://… or http://127.0.0.1:8545"
                onChange={(event) => {
                  cancel();
                  setFeedbackStep("rpc");
                  setRpc(event.target.value);
                  setError("");
                  setStatus("RPC changed. Previous observation cleared; no automatic request.");
                }}
                aria-describedby="rpc-help rpc-feedback"
              />
              <p id="rpc-help" className="muted">
                Use HTTPS, or HTTP on localhost or 127.0.0.1. Explicit check only. At most 16
                read-only calls, 1 MiB per response, 4 MiB total and 25 seconds. No retry,
                redirects, cookies or background refresh.
              </p>
              <div className="actions">
                <button
                  disabled={Boolean(busy) || !proposal || !rpc.trim()}
                  onClick={(event) => {
                    if (!proposal) return;
                    void run(
                      "rpc",
                      "Checking independent RPC…",
                      event.currentTarget,
                      async (signal) => {
                        const value = await inspectIndependent(proposal, rpc, signal);
                        return () => {
                          setObservation(value);
                          setStatus(
                            "Independent snapshot checked. This is an observation, not permission to execute.",
                          );
                        };
                      },
                    );
                  }}
                >
                  Check current Safe snapshot
                </button>
                {busy && feedbackStep === "rpc" && (
                  <button className="quiet" onClick={cancel}>
                    Cancel check
                  </button>
                )}
              </div>
              {inspection && (
                <div className="observation">
                  <h3>RPC-reported snapshot · block {inspection.blockNumber}</h3>
                  <p>
                    Recognized {observation.variant} {inspection.version} runtime and matching
                    contract transaction hash at this block. Reorg anchor checked; provider honesty
                    and finality are not proven.
                  </p>
                  <dl className="fields">
                    <dt>Block hash</dt>
                    <dd>{observation.blockHash}</dd>
                    <dt>Observed nonce</dt>
                    <dd>{inspection.nonce}</dd>
                    <dt>Proposal nonce</dt>
                    <dd>
                      {proposal?.transaction.nonce} —{" "}
                      {inspection.nonceMatches ? "matches snapshot" : "does not match snapshot"}
                    </dd>
                    <dt>Threshold</dt>
                    <dd>
                      {inspection.threshold} of {inspection.owners.length}
                    </dd>
                    <dt>Signatures from observed owners</dt>
                    <dd>{currentApprovals.length} — not execution readiness</dd>
                  </dl>
                  <details>
                    <summary>Observed owners</summary>
                    <pre>{inspection.owners.join("\n")}</pre>
                  </details>
                  <p className="muted">
                    Snapshots become stale. Recheck authority in the signing/execution client.
                    Guards, modules, destination effects and receipt inclusion are not qualified
                    here.
                  </p>
                </div>
              )}
            </section>
          </>
        )}
        <footer>
          No wallet · No signing · No transaction submission · No persistent storage
          <br />
          Installed assets must be trusted. Completely offline use requires retained files or pasted
          data.
        </footer>
      </div>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing recovery root");
createRoot(root).render(<Recovery />);
