import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  decodeContractAbiCandidates,
  type ContractAbiCandidates as DecodedCandidates,
  type ContractAbiEvidence,
  type TransactionAnalysis,
} from "@safu/core";
import {
  decodeImplementationAbiCandidates,
  type ImplementationAbiCandidates as ImplementationResult,
} from "@safu/core/implementation-abi";
import { keccak256, zeroAddress, type Address, type Hex } from "viem";
import { AppError } from "../api.js";
import { readContractEvidence, readImplementationEvidence } from "../evidence-lookup.js";
import { useAutomaticLookup } from "../use-automatic-lookup.js";
import { FunctionSignatureCandidates } from "./FunctionSignatureCandidates.js";
import { DecodedArgumentValue } from "./DecodedArgumentValue.js";
import "./ContractAbiCandidates.css";

interface ContractDecodingView {
  options: ReactNode;
  status: ReactNode;
  optionsSummary: RefObject<HTMLElement | null>;
}

interface Props {
  chainId: number;
  proposalHash: Hex;
  call: TransactionAnalysis["explanation"]["root"];
  frozenEvidence?: ContractAbiEvidence | undefined;
  observedEvidence?: ContractAbiEvidence | undefined;
  allowImplementationLookup?: boolean;
  automatic?: boolean;
  onEvidence?: ((evidence: ContractAbiEvidence | undefined) => void) | undefined;
  render?: ((view: ContractDecodingView) => ReactNode) | undefined;
  contextWarningInOptions?: boolean;
}
interface LookupProps {
  chainId: number;
  address: Address;
  data: Hex;
  nested: boolean;
  operation: 0 | 1;
  frozenEvidence?: ContractAbiEvidence | undefined;
  observedEvidence?: ContractAbiEvidence | undefined;
  implementationEligible: boolean;
  automatic: boolean;
  onEvidence?: ((evidence: ContractAbiEvidence | undefined) => void) | undefined;
  render?: ((view: ContractDecodingView) => ReactNode) | undefined;
  contextWarningInOptions?: boolean;
}
interface Result {
  evidence: ContractAbiEvidence;
  decoded: DecodedCandidates;
}

// A fresh keyed instance contains display evidence only. It receives no wallet,
// proposal mutation, approval collection, simulation or execution callbacks.
export function ContractAbiCandidates({
  chainId,
  proposalHash,
  call,
  frozenEvidence,
  observedEvidence,
  allowImplementationLookup = false,
  contextWarningInOptions = false,
  automatic = false,
  onEvidence,
  render,
}: Props) {
  const implementationEligible =
    allowImplementationLookup &&
    call.path.length === 0 &&
    call.operation === 0 &&
    call.to !== zeroAddress &&
    call.selector !== null &&
    call.data.length >= 10;
  const dataHash = useMemo(() => keccak256(call.data), [call.data]);
  const seed = call.path.length === 0 ? frozenEvidence : undefined;
  const scope = `${proposalHash}:${call.path.join(".")}:${chainId}:${call.to}:${dataHash}:${seed?.abiDigest ?? ""}:${seed?.blockHash ?? ""}:${call.operation}:${implementationEligible}`;
  return (
    <ContractAbiLookup
      key={scope}
      onEvidence={onEvidence}
      render={render}
      chainId={chainId}
      address={call.to}
      data={call.data}
      nested={call.path.length > 0}
      operation={call.operation}
      contextWarningInOptions={contextWarningInOptions}
      frozenEvidence={seed}
      observedEvidence={call.path.length > 0 ? observedEvidence : undefined}
      implementationEligible={implementationEligible}
      automatic={automatic && !seed && call.path.length === 0 && call.operation === 0}
    />
  );
}

function ContractAbiLookup({
  chainId,
  address,
  data,
  nested,
  operation,
  frozenEvidence,
  observedEvidence,
  implementationEligible,
  contextWarningInOptions = false,
  automatic,
  onEvidence,
  render,
}: LookupProps) {
  const [result, setResult] = useState<Result | undefined>(() => {
    const initialEvidence = frozenEvidence ?? observedEvidence;
    if (!initialEvidence) return undefined;
    try {
      const decoded = decodeContractAbiCandidates({ chainId, address, data }, initialEvidence);
      return { evidence: initialEvidence, decoded };
    } catch {
      return undefined;
    }
  });
  const [error, setError] = useState<string>();
  const [implementationResult, setImplementationResult] = useState<ImplementationResult>();
  const [implementationError, setImplementationError] = useState<string>();
  const [directoryFallback, setDirectoryFallback] = useState(false);
  const [pending, setPending] = useState<"direct" | "implementation">();
  const request = useRef<AbortController | undefined>(undefined);
  const revision = useRef(0);
  const lookupButton = useRef<HTMLButtonElement>(null);
  const implementationButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const optionsSummary = useRef<HTMLElement>(null);
  const restoreFocus = useRef<"direct" | "implementation" | undefined>(undefined);
  const unavailable = address === zeroAddress || data.length < 10;
  const markLookupAttempted = useAutomaticLookup(
    automatic && !unavailable ? `${chainId}:${address}:${data}` : undefined,
    () => void automaticLookup(),
    pending !== undefined,
  );

  useEffect(
    () => () => {
      revision.current += 1;
      restoreFocus.current = undefined;
      request.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!pending && restoreFocus.current) {
      const mode = restoreFocus.current;
      restoreFocus.current = undefined;
      if (document.activeElement === document.body) {
        const button = (mode === "direct" ? lookupButton : implementationButton).current;
        if (optionsSummary.current?.parentElement?.hasAttribute("open")) button?.focus();
        else optionsSummary.current?.focus();
      }
    }
  }, [pending]);

  function finish(mode: "direct" | "implementation") {
    restoreFocus.current = document.activeElement === cancelButton.current ? mode : undefined;
    setPending(undefined);
  }

  async function lookup(mode: "direct" | "implementation", refresh = true) {
    if (unavailable || pending || (mode === "implementation" && !implementationEligible)) return;
    markLookupAttempted();
    const token = ++revision.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setDirectoryFallback(false);
    setPending(mode);
    if (mode === "direct") {
      setResult(undefined);
      onEvidence?.(undefined);
      setError(undefined);
    } else {
      setImplementationResult(undefined);
      setImplementationError(undefined);
    }
    try {
      if (mode === "direct") {
        const evidence = await readContractEvidence(chainId, address, controller.signal, refresh);
        if (controller.signal.aborted || token !== revision.current) return;
        const decoded = decodeContractAbiCandidates({ chainId, address, data }, evidence);
        if (controller.signal.aborted || token !== revision.current) return;
        setResult({ evidence, decoded });
        onEvidence?.(decoded.candidates.length > 0 ? evidence : undefined);
        if (decoded.candidates.length === 0) setDirectoryFallback(true);
      } else {
        const evidence = await readImplementationEvidence(
          chainId,
          address,
          controller.signal,
          refresh,
        );
        if (controller.signal.aborted || token !== revision.current) return;
        const decoded = decodeImplementationAbiCandidates({ chainId, address, data }, evidence);
        if (controller.signal.aborted || token !== revision.current) return;
        setImplementationResult(decoded);
      }
    } catch (cause) {
      if (controller.signal.aborted || token !== revision.current) return;
      const message =
        cause instanceof AppError
          ? cause.message.slice(0, 240)
          : mode === "direct"
            ? "This contract ABI could not be interpreted. You can still review the original transaction."
            : "This implementation ABI could not be interpreted. You can still review the original transaction.";
      if (mode === "direct") setError(message);
      else setImplementationError(message);
    } finally {
      if (token === revision.current) finish(mode);
    }
  }

  async function automaticLookup() {
    if (unavailable || pending) return;
    markLookupAttempted();
    const token = ++revision.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setResult(undefined);
    setImplementationResult(undefined);
    setError(undefined);
    setImplementationError(undefined);
    setDirectoryFallback(false);
    setPending("direct");
    try {
      const evidence = await readContractEvidence(chainId, address, controller.signal, false);
      if (controller.signal.aborted || token !== revision.current) return;
      const decoded = decodeContractAbiCandidates({ chainId, address, data }, evidence);
      if (controller.signal.aborted || token !== revision.current) return;
      setResult({ evidence, decoded });
      if (decoded.candidates.length > 0) {
        finish("direct");
        return;
      }
    } catch (cause) {
      if (controller.signal.aborted || token !== revision.current) return;
      setError(
        cause instanceof AppError
          ? cause.message.slice(0, 240)
          : "This contract ABI could not be interpreted. You can still review the original transaction.",
      );
    }
    if (!implementationEligible) {
      setDirectoryFallback(true);
      finish("direct");
      return;
    }
    setPending("implementation");
    try {
      const evidence = await readImplementationEvidence(chainId, address, controller.signal, false);
      if (controller.signal.aborted || token !== revision.current) return;
      const decoded = decodeImplementationAbiCandidates({ chainId, address, data }, evidence);
      if (controller.signal.aborted || token !== revision.current) return;
      setError(undefined);
      setImplementationResult(decoded);
      if (decoded.decoded.candidates.length === 0) setDirectoryFallback(true);
    } catch (cause) {
      if (controller.signal.aborted || token !== revision.current) return;
      setImplementationError(
        cause instanceof AppError
          ? cause.message.slice(0, 240)
          : "This implementation ABI could not be interpreted. You can still review the original transaction.",
      );
      setDirectoryFallback(true);
    } finally {
      if (token === revision.current) finish("implementation");
    }
  }

  function cancel() {
    if (!pending) return;
    revision.current += 1;
    request.current?.abort();
    finish(pending);
  }

  const directoryCandidates = (
    <>
      {automatic && directoryFallback && (
        <FunctionSignatureCandidates key={data} data={data} chainId={chainId} automatic />
      )}
    </>
  );
  const delegatecallContext =
    operation === 1 ? (
      <p className="contract-abi-caution" data-testid="contract-abi-delegate-context">
        Delegatecall uses the caller’s storage and execution context. A target ABI does not resolve
        that context.
      </p>
    ) : null;
  const options = (
    <div className="explanation-decode-options-body">
      {contextWarningInOptions && delegatecallContext}
      {(!frozenEvidence || implementationEligible) && (
        <div className="contract-abi-actions">
          {!frozenEvidence && (
            <button
              ref={lookupButton}
              type="button"
              className="text-button"
              data-testid="lookup-contract-abi"
              disabled={unavailable || pending !== undefined}
              onClick={() => void lookup("direct")}
            >
              {pending === "direct"
                ? "Looking up contract ABI…"
                : result
                  ? "Refresh contract ABI"
                  : "Look up contract ABI"}
            </button>
          )}
          {implementationEligible && (
            <button
              ref={implementationButton}
              type="button"
              className="text-button"
              data-testid="lookup-implementation-abi"
              disabled={pending !== undefined}
              onClick={() => void lookup("implementation")}
            >
              {pending === "implementation"
                ? "Looking up implementation ABI…"
                : implementationResult
                  ? "Refresh implementation ABI"
                  : "Look up implementation ABI"}
            </button>
          )}
        </div>
      )}
      {implementationEligible && (
        <p className="contract-abi-note">
          Implementation lookup checks exact canonical minimal-clone code first, then the target’s
          fixed ERC-1967 slot. It shares the observed implementation address with Sourcify.
        </p>
      )}
      {!unavailable && (
        <p className="contract-abi-note">
          {frozenEvidence
            ? "ABI evidence was captured when preparing this transaction. Edit the transaction to refresh it."
            : "This lookup shares only the chain and target address with Sourcify through Safu, without sending calldata."}
        </p>
      )}
    </div>
  );
  const status = (
    <>
      {pending && (
        <button
          ref={cancelButton}
          type="button"
          className="text-button"
          data-testid="cancel-contract-abi"
          onClick={cancel}
        >
          {pending === "implementation" ? "Cancel implementation lookup" : "Cancel ABI lookup"}
        </button>
      )}
      {unavailable && (
        <p className="contract-abi-caution">
          {address === zeroAddress
            ? "The encoded zero target has no direct ABI lookup. Its execution context is unresolved."
            : "A function selector is needed for ABI lookup."}
        </p>
      )}
      {frozenEvidence && !result && (
        <p className="contract-abi-caution">
          This saved ABI evidence does not match the reviewed call. Review the exact signed fields
          below.
        </p>
      )}
      {nested && (
        <p className="contract-abi-caution">
          This is the encoded target inside an unverified batch. It does not establish which code
          the batch will execute.
        </p>
      )}
      {!contextWarningInOptions && delegatecallContext}
      <div aria-live="polite" aria-atomic="false" aria-busy={pending !== undefined}>
        {error && (
          <p className="contract-abi-caution" role="status" data-testid="contract-abi-error">
            {error}
          </p>
        )}
        {implementationError && (
          <p className="contract-abi-caution" role="status" data-testid="implementation-abi-error">
            {implementationError}
          </p>
        )}
        {implementationResult && (
          <div className="implementation-abi-result" data-testid="implementation-abi-result">
            <p className="contract-abi-heading">
              <strong>
                {implementationResult.decoded.complete &&
                implementationResult.decoded.candidates.length === 1
                  ? "Implementation ABI match"
                  : "Implementation ABI candidates"}
              </strong>
            </p>
            <AbiInterpretations
              decoded={implementationResult.decoded}
              chainId={chainId}
              prefix="implementation-abi"
            />
            <p className="contract-abi-caution" data-testid="implementation-dispatch">
              {implementationResult.evidence.dispatch === "erc1167-canonical"
                ? "Canonical ERC-1167 runtime observed at this block. It delegates in the signed target’s storage context; later code, behavior and effects remain unverified."
                : "Dispatch unverified. These interpretations apply only if the target forwards this call to the recorded implementation. Routing may differ and the implementation can change."}
            </p>
            <ImplementationProvenance result={implementationResult} />
            {implementationResult.decoded.issues.length > 0 && (
              <details className="disclosure contract-abi-source">
                <summary>Implementation lookup limits and omitted interpretations</summary>
                <ul>
                  {implementationResult.decoded.issues.map((issue, index) => (
                    <li key={index}>{issue}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
        {result && (
          <div data-testid="contract-abi-result">
            <p className="contract-abi-heading">
              <strong>Direct ABI matches code read at block {result.evidence.blockNumber}</strong>
            </p>
            <AbiInterpretations decoded={result.decoded} chainId={chainId} prefix="contract-abi" />
            <p className="contract-abi-note">
              Sourcify ·{" "}
              {result.evidence.source.runtimeMatch === "exact_match"
                ? "exact runtime match"
                : "runtime match; metadata differs"}
              . This associates an ABI with inspected code, not its behavior or the transaction’s
              intent.
            </p>
            <p className="contract-abi-note">
              Proxy implementations are unresolved. The ABI may describe only proxy administration.
            </p>
            <details className="disclosure contract-abi-source" data-testid="contract-abi-source">
              <summary>Source and inspected code</summary>
              <dl className="facts">
                <div>
                  <dt>Chain</dt>
                  <dd>
                    <code>{result.evidence.chainId}</code>
                  </dd>
                </div>
                <div>
                  <dt>Code address</dt>
                  <dd>
                    <code>{result.evidence.address}</code>
                  </dd>
                </div>
                <div>
                  <dt>Block hash</dt>
                  <dd>
                    <code>{result.evidence.blockHash}</code>
                  </dd>
                </div>
                <div>
                  <dt>Runtime hash</dt>
                  <dd>
                    <code>{result.evidence.runtimeCodeHash}</code>
                  </dd>
                </div>
                <div>
                  <dt>ABI digest</dt>
                  <dd>
                    <code>{result.evidence.abiDigest}</code>
                  </dd>
                </div>
                <div>
                  <dt>Sourcify match</dt>
                  <dd>
                    <code>{result.evidence.source.matchId}</code>
                  </dd>
                </div>
                <div>
                  <dt>Retrieved</dt>
                  <dd>{new Date(result.evidence.source.retrievedAt).toLocaleString()}</dd>
                </div>
                {result.evidence.source.verifiedAt && (
                  <div>
                    <dt>Source verified</dt>
                    <dd>{new Date(result.evidence.source.verifiedAt).toLocaleString()}</dd>
                  </div>
                )}
              </dl>
              <p className="contract-abi-note">
                This is evidence from Sourcify and the configured RPC at the inspected block. It is
                not an audit, finality proof or guarantee about execution.
              </p>
            </details>
            {result.decoded.issues.length > 0 && (
              <details className="disclosure contract-abi-source">
                <summary>Lookup limits and omitted interpretations</summary>
                <ul>
                  {result.decoded.issues.map((issue, index) => (
                    <li key={index}>{issue}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
    </>
  );
  if (render)
    return render({
      options,
      status: (
        <>
          {directoryCandidates}
          {status}
        </>
      ),
      optionsSummary,
    });

  return (
    <div className="contract-abi-lookup" data-testid="contract-abi-lookup">
      {directoryCandidates}
      <details className="disclosure explanation-decode-options" data-testid="abi-decode-options">
        <summary ref={optionsSummary}>ABI decode options</summary>
        {options}
      </details>
      {status}
    </div>
  );
}

function AbiInterpretations({
  decoded,
  prefix,
  chainId,
}: {
  decoded: DecodedCandidates;
  prefix: string;
  chainId: number;
}) {
  const inline = decoded.complete && decoded.candidates.length === 1;
  return (
    <>
      {!decoded.complete && (
        <p className="contract-abi-caution" data-testid={`${prefix}-incomplete`}>
          Interpretation is incomplete. Some ABI entries or encodings were not examined.
        </p>
      )}
      {decoded.candidates.length > 1 && (
        <p className="contract-abi-note" data-testid={`${prefix}-ambiguity`}>
          {decoded.candidates.length} compatible ABI interpretations.
        </p>
      )}
      {decoded.candidates.length === 0 ? (
        <p className="contract-abi-note" data-testid={`${prefix}-empty`}>
          No compatible function was found in this ABI. The call remains unknown; review the raw
          calldata or separate directory candidates.
        </p>
      ) : (
        <ol className="contract-abi-candidates">
          {decoded.candidates.map((candidate, index) => {
            const body = (
              <>
                {inline && (
                  <p className="contract-abi-signature">
                    <code>{candidate.signature}</code>
                  </p>
                )}
                <CandidateArguments candidate={candidate} chainId={chainId} />
              </>
            );
            return (
              <li key={`${index}:${candidate.signature}`}>
                {inline ? (
                  <div data-testid={`${prefix}-candidate`}>{body}</div>
                ) : (
                  <details className="disclosure" data-testid={`${prefix}-candidate`}>
                    <summary>
                      <code>{candidate.signature}</code>
                    </summary>
                    {body}
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

function CandidateArguments({
  candidate,
  chainId,
}: {
  candidate: DecodedCandidates["candidates"][number];
  chainId: number;
}) {
  return candidate.arguments.length === 0 ? (
    <p className="contract-abi-note">No arguments</p>
  ) : (
    <dl className="decoded-arguments">
      {candidate.arguments.map((argument, argumentIndex) => (
        <div key={argumentIndex}>
          <dt>
            {argument.name || `Argument ${argumentIndex + 1}`} <code>{argument.type}</code>
          </dt>
          <dd>
            <DecodedArgumentValue
              label={
                argument.name
                  ? `${argument.name}, argument ${argumentIndex + 1}`
                  : `Argument ${argumentIndex + 1}`
              }
              argument={argument}
              chainId={chainId}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ImplementationProvenance({ result }: { result: ImplementationResult }) {
  const evidence = result.evidence,
    source = evidence.implementationAbi.source,
    clone = evidence.schemaVersion === "safu.erc1167-implementation-abi.v1";
  const fields = [
    ["Chain", evidence.chainId],
    ["Signed target", evidence.target],
    ["Recorded implementation", evidence.implementation],
    ["Block number", evidence.blockNumber],
    ["Block hash", evidence.blockHash],
    ["Target runtime hash", evidence.targetRuntimeCodeHash],
    ["Implementation runtime hash", evidence.implementationAbi.runtimeCodeHash],
    ...(clone
      ? [
          ["Association", "Canonical ERC-1167 runtime"],
          ["Target runtime", evidence.targetRuntimeCode],
        ]
      : [
          ["Implementation slot", evidence.slot],
          ["Stored slot word", evidence.slotWord],
        ]),
    ["ABI digest", evidence.implementationAbi.abiDigest],
    ["Sourcify match", source.matchId],
    ["Retrieved", new Date(source.retrievedAt).toLocaleString()],
    ...(source.verifiedAt
      ? [["Source verified", new Date(source.verifiedAt).toLocaleString()]]
      : []),
  ];
  return (
    <details className="disclosure contract-abi-source" data-testid="implementation-abi-source">
      <summary>Implementation source and inspected state</summary>
      <p className="contract-abi-note">
        Sourcify ·{" "}
        {source.runtimeMatch === "exact_match"
          ? "exact runtime match"
          : "runtime match; metadata differs"}
        .{" "}
        {clone
          ? "The observed canonical runtime embeds this implementation and delegates in the signed target’s storage context. Later code, behavior and effects remain unverified."
          : "An observed slot and matching ABI do not verify the target’s routing or execution."}
      </p>
      <dl className="facts">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <code>{value}</code>
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
