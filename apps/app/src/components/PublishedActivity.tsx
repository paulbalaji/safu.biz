import type { PublishedRecord } from "../publication-discovery.js";
import "./PublishedActivity.css";
export interface PublishedActivityResult {
  chainId: number;
  safe: string;
  state: "running" | "complete" | "incomplete" | "stopped" | "cancelled" | "reorg";
  coverage: {
    fromBlock: string;
    toBlock: string;
    nextFromBlock: string | null;
    anchor?: { blockNumber: string; blockHash: string } | undefined;
  };
  records: PublishedRecord[];
  reason?: string | undefined;
}
export interface PublishedActivityProps {
  enabled: boolean;
  busy: boolean;
  result?: PublishedActivityResult | undefined;
  error?: string | undefined;
  selectedHash?: string | undefined;
  onOpen(record: PublishedRecord): void;
  onRetry?: (() => void) | undefined;
  onDownloadReferences?: (() => void) | undefined;
}
export function PublishedActivity(props: PublishedActivityProps) {
  if (!props.enabled) return null;
  const { result } = props;
  const covered =
    result &&
    typeof result.coverage.nextFromBlock === "string" &&
    /^(?:0|[1-9][0-9]{0,77})$/.test(result.coverage.nextFromBlock) &&
    /^(?:0|[1-9][0-9]{0,77})$/.test(result.coverage.fromBlock) &&
    BigInt(result.coverage.nextFromBlock) > BigInt(result.coverage.fromBlock);
  return (
    <section className="published-activity" data-testid="published-activity" aria-busy={props.busy}>
      <div className="published-activity-heading">
        <h2>Onchain proposals</h2>
        {props.busy && <span role="status">Discovering…</span>}
      </div>
      {covered && result && (
        <p className="field-note">
          Checked blocks {result.coverage.fromBlock}–
          {(BigInt(result.coverage.nextFromBlock ?? "0") - 1n).toString()}
          {result.state === "complete" ? " in this window" : " so far"}. Discovery reports RPC
          evidence; it does not establish finality or current approval eligibility.
        </p>
      )}
      {result && !["running", "complete"].includes(result.state) && (
        <p className="field-note">
          Discovery is {result.state}. Previously retained records remain candidates; check a
          transaction before approving or executing it.
        </p>
      )}
      {!props.busy && result?.state === "complete" && !result.records.length && (
        <p className="empty-state">No proposals found in the checked window.</p>
      )}
      {result?.records.map((record) => (
        <div
          className="published-activity-row"
          key={record.proposal.safeTxHash}
          data-selected={props.selectedHash === record.proposal.safeTxHash}
        >
          <div>
            <strong>Nonce {record.proposal.transaction.nonce}</strong>
            <code>{record.proposal.safeTxHash}</code>
          </div>
          <div>
            <span>
              {record.approvals.length} approval reference
              {record.approvals.length === 1 ? "" : "s"}
            </span>
            <code>{record.proposal.transaction.to}</code>
          </div>
          <button
            type="button"
            className="button button-light"
            disabled={props.busy}
            onClick={() => props.onOpen(record)}
          >
            Review
          </button>
        </div>
      ))}
      <div className="publication-buttons">
        {props.onDownloadReferences && Boolean(result?.records.length) && (
          <button type="button" className="text-button" onClick={props.onDownloadReferences}>
            Download references
          </button>
        )}
        {props.onRetry && (
          <button
            type="button"
            className="text-button"
            disabled={props.busy}
            onClick={props.onRetry}
          >
            Check again
          </button>
        )}
      </div>
      {props.error && (
        <p className="inline-error" role="alert">
          {props.error}
        </p>
      )}
    </section>
  );
}
