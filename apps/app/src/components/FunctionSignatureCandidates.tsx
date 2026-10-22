import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  decodeFunctionCandidates,
  type FunctionCandidates,
  type FunctionSignatures,
} from "@safu/core";
import type { Hex } from "viem";
import { AppError } from "../api.js";
import { readSelectorEvidence } from "../evidence-lookup.js";
import { useAutomaticLookup } from "../use-automatic-lookup.js";
import "./FunctionSignatureCandidates.css";
import { DecodedArgumentValue } from "./DecodedArgumentValue.js";

interface FunctionDecodingView {
  options: ReactNode;
  status: ReactNode;
}

// A keyed instance belongs to exactly one proposal/call/calldata scope. This
// optional lookup never receives a wallet, approval collection or signing callback.
export function FunctionSignatureCandidates({
  data,
  chainId,
  automatic = false,
  evidence,
  render,
}: {
  data: Hex;
  chainId: number;
  automatic?: boolean;
  evidence?: FunctionSignatures | undefined;
  render?: ((view: FunctionDecodingView) => ReactNode) | undefined;
}) {
  const [manualResult, setResult] = useState<FunctionCandidates>();
  const result = useMemo(() => {
    if (manualResult) return manualResult;
    if (!evidence) return undefined;
    try {
      return decodeFunctionCandidates(data, evidence);
    } catch {
      return undefined;
    }
  }, [manualResult, evidence, data]);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  const revision = useRef(0);
  const markLookupAttempted = useAutomaticLookup(
    automatic ? data : undefined,
    () => void lookup(false),
    pending,
  );
  useEffect(
    () => () => {
      revision.current += 1;
      request.current?.abort();
    },
    [],
  );

  async function lookup(refresh = true) {
    markLookupAttempted();
    const token = ++revision.current;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(undefined);
    try {
      const observed = await readSelectorEvidence(data.slice(0, 10), controller.signal, refresh);
      if (controller.signal.aborted || token !== revision.current) return;
      const decoded = decodeFunctionCandidates(data, observed);
      if (controller.signal.aborted || token !== revision.current) return;
      setResult(decoded);
    } catch (cause) {
      if (controller.signal.aborted || token !== revision.current) return;
      setError(
        cause instanceof AppError
          ? cause.message
          : "These function candidates could not be interpreted. The original transaction is still available.",
      );
    } finally {
      if (token === revision.current) setPending(false);
    }
  }

  function cancel() {
    revision.current += 1;
    request.current?.abort();
    setPending(false);
  }

  const options = (
    <div className="explanation-decode-options-body">
      <div className="function-lookup-actions">
        <button
          type="button"
          className="text-button"
          data-testid="lookup-function"
          disabled={pending}
          onClick={() => void lookup()}
        >
          {pending
            ? "Looking up function…"
            : result
              ? "Refresh function candidates"
              : "Look up function candidates"}
        </button>
      </div>
      <p className="function-lookup-note">
        Sends only {data.slice(0, 10)} to 4byte.directory through Safu. Results do not verify the
        target or what it will do.
      </p>
    </div>
  );
  const status = (
    <>
      {pending && (
        <button type="button" className="text-button" onClick={cancel}>
          Cancel lookup
        </button>
      )}
      <div aria-live="polite" aria-atomic="false" aria-busy={pending}>
        {error && (
          <p className="function-lookup-error" role="status" data-testid="function-lookup-error">
            {error}
          </p>
        )}
        {result && (
          <div data-testid="function-lookup-result">
            <p className="function-lookup-heading">
              <strong>Unverified function candidates</strong>
            </p>
            <p className="function-lookup-note">
              {result.source} · retrieved {new Date(result.retrievedAt).toLocaleString()}. These
              encodings fit the complete calldata; a selector match is not proof of intent.
            </p>
            {!result.complete && (
              <p className="function-lookup-limited" data-testid="function-lookup-incomplete">
                Interpretation is incomplete. The directory or decoding limits exclude some possible
                candidates.
              </p>
            )}
            {result.candidates.length === 0 ? (
              <p className="function-lookup-note">
                No compatible interpretation was found in the examined signatures. Review the raw
                calldata.
              </p>
            ) : (
              <ol className="function-lookup-candidates">
                {result.candidates.map((candidate) => (
                  <li key={candidate.signature}>
                    <details className="disclosure" data-testid="function-candidate">
                      <summary>
                        <code className="mono-value">{candidate.signature}</code>
                      </summary>
                      {candidate.arguments.length === 0 ? (
                        <p className="function-lookup-note">No arguments</p>
                      ) : (
                        <dl className="decoded-arguments">
                          {candidate.arguments.map((argument, index) => (
                            <div key={index}>
                              <dt>
                                Argument {index + 1} <code>{argument.type}</code>
                              </dt>
                              <dd>
                                <DecodedArgumentValue
                                  label={`Argument ${index + 1}`}
                                  argument={argument}
                                  chainId={chainId}
                                />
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
            {result.issues.length > 0 && (
              <details className="disclosure function-lookup-issues">
                <summary>Lookup limits and omitted interpretations</summary>
                <ul>
                  {result.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
    </>
  );
  if (render) return render({ options, status });

  return (
    <div className="function-lookup" data-testid="function-lookup">
      <details
        className="disclosure explanation-decode-options"
        data-testid="function-decode-options"
      >
        <summary>Function decode options</summary>
        {options}
      </details>
      {status}
    </div>
  );
}
