import { useEffect, useMemo, useRef, useState } from "react";
import {
  decodeContractAbiCandidates,
  type ContractAbiCandidates as DecodedCandidates,
  type ContractAbiEvidence,
  type ProposalExplanation,
} from "@safu/core";
import { keccak256, zeroAddress, type Address, type Hex } from "viem";
import { api, AppError } from "../api.js";
import "./ContractAbiCandidates.css";

interface Props {
  chainId: number;
  proposalHash: Hex;
  call: ProposalExplanation["root"];
  frozenEvidence?: ContractAbiEvidence | undefined;
}
interface LookupProps {
  chainId: number;
  address: Address;
  data: Hex;
  nested: boolean;
  operation: 0 | 1;
  frozenEvidence?: ContractAbiEvidence | undefined;
}
interface Result {
  evidence: ContractAbiEvidence;
  decoded: DecodedCandidates;
}

// A fresh keyed instance contains display evidence only. It receives no wallet,
// proposal mutation, approval collection, simulation or execution callbacks.
export function ContractAbiCandidates({ chainId, proposalHash, call, frozenEvidence }: Props) {
  const dataHash = useMemo(() => keccak256(call.data), [call.data]);
  const seed = call.path.length === 0 ? frozenEvidence : undefined;
  const scope = `${proposalHash}:${call.path.join(".")}:${chainId}:${call.to}:${dataHash}:${seed?.abiDigest ?? ""}:${seed?.blockHash ?? ""}`;
  return (
    <ContractAbiLookup
      key={scope}
      chainId={chainId}
      address={call.to}
      data={call.data}
      nested={call.path.length > 0}
      operation={call.operation}
      frozenEvidence={seed}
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
}: LookupProps) {
  const [result, setResult] = useState<Result | undefined>(() => {
    if (!frozenEvidence) return undefined;
    try {
      const decoded = decodeContractAbiCandidates({ chainId, address, data }, frozenEvidence);
      return { evidence: frozenEvidence, decoded };
    } catch {
      return undefined;
    }
  });
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const revision = useRef(0);
  const lookupButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const unavailable = address === zeroAddress || data.length < 10;

  useEffect(
    () => () => {
      revision.current += 1;
      restoreFocus.current = false;
      request.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!pending && restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body) lookupButton.current?.focus();
    }
  }, [pending]);

  function finish() {
    restoreFocus.current = document.activeElement === cancelButton.current;
    setPending(false);
  }

  async function lookup() {
    if (unavailable || pending) return;
    const token = ++revision.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setResult(undefined);
    setError(undefined);
    try {
      const evidence = await api.contractAbi(chainId, address, controller.signal);
      if (controller.signal.aborted || token !== revision.current) return;
      const decoded = decodeContractAbiCandidates({ chainId, address, data }, evidence);
      if (controller.signal.aborted || token !== revision.current) return;
      setResult({ evidence, decoded });
    } catch (cause) {
      if (controller.signal.aborted || token !== revision.current) return;
      setError(
        cause instanceof AppError
          ? cause.message.slice(0, 240)
          : "This contract ABI could not be interpreted. You can still review the original transaction.",
      );
    } finally {
      if (token === revision.current) finish();
    }
  }

  function cancel() {
    revision.current += 1;
    request.current?.abort();
    finish();
  }

  return (
    <div className="contract-abi-lookup" data-testid="contract-abi-lookup">
      {!frozenEvidence && (
        <div className="contract-abi-actions">
          <button
            ref={lookupButton}
            type="button"
            className="text-button"
            data-testid="lookup-contract-abi"
            disabled={unavailable || pending}
            onClick={() => void lookup()}
          >
            {pending
              ? "Looking up contract ABI…"
              : result
                ? "Refresh contract ABI"
                : "Look up contract ABI"}
          </button>
          {pending && (
            <button
              ref={cancelButton}
              type="button"
              className="text-button"
              data-testid="cancel-contract-abi"
              onClick={cancel}
            >
              Cancel ABI lookup
            </button>
          )}
        </div>
      )}
      <p className="contract-abi-note">
        {frozenEvidence
          ? "ABI evidence was captured when preparing this transaction. Edit the transaction to refresh it."
          : unavailable
            ? address === zeroAddress
              ? "The encoded zero target has no direct ABI lookup. Its execution context is unresolved."
              : "A function selector is needed for ABI lookup."
            : "This lookup shares only the chain and target address with Sourcify through Safu, without sending calldata."}
      </p>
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
      {operation === 1 && (
        <p className="contract-abi-caution">
          Delegatecall uses the caller’s storage and execution context. A target ABI does not
          resolve that context.
        </p>
      )}
      <div aria-live="polite" aria-atomic="false" aria-busy={pending}>
        {error && (
          <p className="contract-abi-caution" role="status" data-testid="contract-abi-error">
            {error}
          </p>
        )}
        {result && (
          <div data-testid="contract-abi-result">
            <p className="contract-abi-heading">
              <strong>ABI matches code read at block {result.evidence.blockNumber}</strong>
            </p>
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
            {!result.decoded.complete && (
              <p className="contract-abi-caution" data-testid="contract-abi-incomplete">
                Interpretation is incomplete. Some ABI entries or encodings were not examined.
              </p>
            )}
            {result.decoded.candidates.length > 1 && (
              <p className="contract-abi-note" data-testid="contract-abi-ambiguity">
                {result.decoded.candidates.length} compatible ABI interpretations.
              </p>
            )}
            {result.decoded.candidates.length === 0 ? (
              <p className="contract-abi-note" data-testid="contract-abi-empty">
                No compatible function was found in this ABI. The call remains unknown; review the
                raw calldata or separate directory candidates.
              </p>
            ) : (
              <ol className="contract-abi-candidates">
                {result.decoded.candidates.map((candidate, index) => (
                  <li key={`${index}:${candidate.signature}`}>
                    <details data-testid="contract-abi-candidate">
                      <summary>
                        <code>{candidate.signature}</code>
                      </summary>
                      {candidate.arguments.length === 0 ? (
                        <p className="contract-abi-note">No arguments</p>
                      ) : (
                        <dl>
                          {candidate.arguments.map((argument, argumentIndex) => (
                            <div key={argumentIndex}>
                              <dt>
                                {argument.name || `Argument ${argumentIndex + 1}`}{" "}
                                <code>{argument.type}</code>
                              </dt>
                              <dd>
                                <pre>
                                  {typeof argument.value === "string"
                                    ? argument.value
                                    : JSON.stringify(argument.value, null, 2)}
                                </pre>
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </details>
                  </li>
                ))}
              </ol>
            )}
            <details className="contract-abi-source" data-testid="contract-abi-source">
              <summary>Source and inspected code</summary>
              <dl>
                <div>
                  <dt>Chain</dt>
                  <dd>{result.evidence.chainId}</dd>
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
                  <dd>{result.evidence.source.matchId}</dd>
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
              <details className="contract-abi-source">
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
    </div>
  );
}
