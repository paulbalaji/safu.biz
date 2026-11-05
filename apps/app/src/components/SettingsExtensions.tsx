import { useEffect, useRef, useState } from "react";
import type { SafeExtensionsObservation, SafeExtensionsReference } from "@safu/core";
import { api } from "../api.js";
import { Icon } from "../Icon.js";
import "./SettingsExtensions.css";

interface ObservationState {
  scope: string;
  observation?: SafeExtensionsObservation | undefined;
  pending: boolean;
  error: boolean;
}

export function SettingsExtensions({
  reference,
  active,
}: {
  reference: SafeExtensionsReference;
  active: boolean;
}) {
  const { chainId, safe, version } = reference;
  const scope = `${chainId}:${safe}:${version}`;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<ObservationState>();
  const completedRead = useRef<{ scope: string; revision: number } | undefined>(undefined);
  useEffect(() => {
    if (!active) return;
    if (completedRead.current?.scope === scope && completedRead.current.revision === revision)
      return;
    const controller = new AbortController();
    let current = true;
    setState((previous) => ({
      scope,
      observation: previous?.scope === scope ? previous.observation : undefined,
      pending: true,
      error: false,
    }));
    void api.safeExtensions({ chainId, safe, version }, controller.signal).then(
      (observation) => {
        if (current && !controller.signal.aborted) {
          completedRead.current = { scope, revision };
          setState({ scope, observation, pending: false, error: false });
        }
      },
      () => {
        if (current && !controller.signal.aborted) {
          completedRead.current = { scope, revision };
          setState((previous) => ({
            scope,
            observation: previous?.scope === scope ? previous.observation : undefined,
            pending: false,
            error: true,
          }));
        }
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [active, scope, chainId, safe, version, revision]);
  const displayed = state?.scope === scope ? state : undefined;
  const observation = displayed?.observation;
  const observed =
    observation?.status === "complete" || observation?.status === "partial"
      ? observation
      : undefined;
  const pending = active && displayed?.pending === true;
  function addressField(field: NonNullable<typeof observed>["guard"]) {
    if (field.status === "unavailable") return <span className="muted">Unavailable</span>;
    return field.address ? <code>{field.address}</code> : <span>None observed</span>;
  }
  return (
    <section className="settings-extensions" data-testid="settings-extensions" aria-busy={pending}>
      <div className="section-heading">
        <h3>Execution extensions</h3>
        <button
          className="icon-button"
          type="button"
          disabled={!active}
          aria-disabled={!active || pending}
          aria-label="Refresh execution extensions"
          onClick={() => {
            if (active && !pending) setRevision((value) => value + 1);
          }}
        >
          <Icon name="refresh" />
        </button>
      </div>
      {pending && (
        <p className="field-note" role="status">
          Checking extensions…
        </p>
      )}
      {displayed?.error && (
        <p className="field-note" role="status">
          Extension check unavailable.{observation ? " Showing the previous observation." : ""}
        </p>
      )}
      {observed && (
        <dl className="facts extension-fields">
          <div>
            <dt>Transaction guard</dt>
            <dd>{addressField(observed.guard)}</dd>
          </div>
          <div>
            <dt>Fallback handler</dt>
            <dd>{addressField(observed.fallbackHandler)}</dd>
          </div>
          <div>
            <dt>Modules</dt>
            <dd>
              {observed.modules.status === "unavailable" ? (
                <span className="muted">Unavailable</span>
              ) : observed.modules.addresses.length === 0 && !observed.modules.continuation ? (
                "None observed"
              ) : (
                <details className="disclosure">
                  <summary>
                    {observed.modules.addresses.length} shown
                    {observed.modules.continuation ? "; more reported" : ""}
                  </summary>
                  <ul>
                    {observed.modules.addresses.map((module) => (
                      <li key={module}>
                        <code>{module}</code>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </dd>
          </div>
        </dl>
      )}
      {observation?.status === "unsupported" && (
        <p className="field-note">
          {observation.reason === "version_mismatch"
            ? "This Safe now reports a different version. Reload the account before checking extensions."
            : "This Safe’s reported layout is unsupported. No extension values are shown."}
        </p>
      )}
      {observation?.status === "unavailable" && (
        <p className="field-note">
          Extension observations are unavailable. Missing values do not mean no extensions.
        </p>
      )}
      {observation && (
        <details className="disclosure extension-observation">
          <summary>Observation details{observed?.status === "partial" ? " · Partial" : ""}</summary>
          <p>Reported-version layout; runtime identity has not been checked.</p>
          {observation.reportedVersion && <p>Reports Safe {observation.reportedVersion}.</p>}
          {observation.blockNumber !== undefined && (
            <p>
              Block {observation.blockNumber} <code>{observation.blockHash}</code>
            </p>
          )}
          {observed && (
            <p>
              Numeric-height reads bracketed by matching headers; fields are not bound individually
              to the block hash.
            </p>
          )}
        </details>
      )}
    </section>
  );
}
