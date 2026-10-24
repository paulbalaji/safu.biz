import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useContacts } from "../contacts-context.js";
import {
  applyBrowserData,
  BrowserDataPreviewStaleError,
  createBrowserDataTransfer,
  previewBrowserData,
  readBrowserDataFile,
  type BrowserDataApplyResult,
  type BrowserDataPreview,
} from "../browser-data.js";
import {
  readSavedSafesRecovery,
  repairSavedSafeNames,
  type SavedSafe,
  type SavedSafesRecovery,
} from "../saved-safes.js";
import { displayFileName } from "../presentation-text.js";
import { downloadJson } from "../proposals.js";
import "./BrowserDataTransfer.css";

export interface BrowserDataTransferProps {
  savedSafes: readonly SavedSafe[];
  savedSafesWarning?: string | undefined;
  hasUnsavedBookmarks: boolean;
  reloadSavedSafes(): void;
}

function appliedMessage(result: BrowserDataApplyResult) {
  const changed = [result.safes.status, result.contacts.status].filter(
    (status) => status === "applied",
  ).length;
  const failed = [result.safes.status, result.contacts.status].filter(
    (status) => status === "failed",
  ).length;
  if (failed === 2) return "Saved Safes and Contacts could not be saved. Existing data was kept.";
  if (result.safes.status === "failed") {
    const contactsOutcome =
      result.contacts.status === "applied" ? "were imported" : "were unchanged";
    return `Contacts ${contactsOutcome}. Saved Safes could not be saved and were kept unchanged.`;
  }
  if (result.contacts.status === "failed") {
    const safesOutcome = result.safes.status === "applied" ? "were imported" : "were unchanged";
    return `Saved Safes ${safesOutcome}. Contacts could not be saved and were kept unchanged.`;
  }
  if (changed === 0) return "The imported file matches the browser data already saved here.";
  return "Saved Safes and Contacts were imported into this browser.";
}

export function BrowserDataTransfer({
  savedSafes,
  savedSafesWarning,
  hasUnsavedBookmarks,
  reloadSavedSafes,
}: BrowserDataTransferProps) {
  const contacts = useContacts();
  const revision = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<BrowserDataPreview>();
  const [replaceNames, setReplaceNames] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [recovery, setRecovery] = useState<SavedSafesRecovery>();
  const [repairedNames, setRepairedNames] = useState<string[]>([]);
  const [originalDownloadRequested, setOriginalDownloadRequested] = useState(false);
  const importUnavailable = savedSafesWarning !== undefined || contacts.warning !== undefined;

  useEffect(
    () => () => {
      revision.current++;
    },
    [],
  );

  function resetPreview() {
    revision.current++;
    setPreview(undefined);
    setReplaceNames(false);
    setReading(false);
    if (fileInput.current) fileInput.current.value = "";
  }

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const token = ++revision.current;
    setPreview(undefined);
    setReplaceNames(false);
    setStatus(undefined);
    setError(undefined);
    const files = event.target.files;
    const selected = files?.item(0);
    if (!files || files.length !== 1 || !selected) {
      setError("Choose one Safu browser-data JSON file.");
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    if (importUnavailable) {
      setError("Retry or reset unsaved browser data before applying an import.");
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    setReading(true);
    try {
      const transfer = await readBrowserDataFile(selected, () => revision.current === token);
      if (revision.current !== token) return;
      setPreview(previewBrowserData(transfer));
    } catch (failure) {
      if (revision.current !== token) return;
      if (fileInput.current) fileInput.current.value = "";
      setError(
        failure instanceof Error ? failure.message.slice(0, 300) : "Browser-data import failed.",
      );
    } finally {
      if (revision.current === token) setReading(false);
    }
  }

  function exportData() {
    setError(undefined);
    setStatus(undefined);
    try {
      downloadJson(
        "safu-browser-data.json",
        createBrowserDataTransfer(savedSafes, contacts.contacts),
      );
      setStatus(
        importUnavailable
          ? "Browser-data download requested for the valid entries visible in this tab. Unreadable saved data was not included."
          : "Browser-data download requested. Check that the JSON file was saved.",
      );
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message.slice(0, 300)
          : "Browser data could not be exported.",
      );
    }
  }

  function reviewRecovery() {
    resetPreview();
    setRecovery(undefined);
    setOriginalDownloadRequested(false);
    setError(undefined);
    setStatus(undefined);
    try {
      const snapshot = readSavedSafesRecovery();
      setRecovery(snapshot);
      setRepairedNames(snapshot.safes?.map((entry) => (entry.needsName ? "" : entry.name)) ?? []);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Bookmark recovery is unavailable.");
    }
  }

  function downloadOriginal() {
    if (!recovery) return;
    setError(undefined);
    try {
      const url = URL.createObjectURL(new Blob([recovery.text], { type: "application/json" }));
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "safu-original-bookmarks.json";
        anchor.click();
        setOriginalDownloadRequested(true);
        setStatus("Original bookmark download requested. Check the file before saving repairs.");
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
    } catch {
      setError("Original bookmark download could not be requested. No data was changed.");
    }
  }

  function saveRepair() {
    if (!recovery || !originalDownloadRequested) return;
    setError(undefined);
    setStatus(undefined);
    try {
      repairSavedSafeNames(recovery.text, repairedNames, hasUnsavedBookmarks);
      reloadSavedSafes();
      setRecovery(undefined);
      setStatus("Stored Safe names were repaired. All saved account identities were kept.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Bookmark recovery failed.");
    }
  }

  function apply() {
    if (!preview) return;
    setError(undefined);
    setStatus(undefined);
    if (importUnavailable) {
      setError("Retry or reset unsaved browser data before applying an import.");
      return;
    }
    try {
      const result = applyBrowserData(preview, replaceNames);
      contacts.reload();
      reloadSavedSafes();
      setStatus(appliedMessage(result));
      resetPreview();
    } catch (failure) {
      if (failure instanceof BrowserDataPreviewStaleError) resetPreview();
      setError(
        failure instanceof Error ? failure.message.slice(0, 300) : "Browser-data import failed.",
      );
    }
  }

  return (
    <section className="browser-data-transfer" data-testid="browser-data-transfer">
      <div className="browser-data-heading">
        <div>
          <h2>Browser data</h2>
          <p>Move saved Safe bookmarks and Contacts between browsers.</p>
        </div>
        <button className="button button-light" type="button" onClick={exportData}>
          Export JSON
        </button>
      </div>
      {savedSafesWarning !== undefined && (
        <div className="bookmark-recovery" data-testid="bookmark-recovery">
          <h3>Recover stored bookmarks</h3>
          <p>
            Unreadable bookmarks have been kept unchanged. Download the original data, then repair
            unsupported names where account identities are valid.
          </p>
          <button className="button button-light" type="button" onClick={reviewRecovery}>
            Review stored bookmarks
          </button>
          {recovery && (
            <>
              <button className="button button-light" type="button" onClick={downloadOriginal}>
                Download original bookmark data
              </button>
              {!recovery.safes ? (
                <p role="status">
                  This data cannot be repaired by changing names alone. The original download is
                  available; nothing has been replaced.
                </p>
              ) : !recovery.safes.some((entry) => entry.needsName) ? (
                <p role="status">
                  Stored names are already valid. Export any tab-only bookmarks, then open a fresh
                  page to load the stored list.
                </p>
              ) : (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    saveRepair();
                  }}
                >
                  <ul>
                    {recovery.safes.map((entry, index) => (
                      <li key={entry.id}>
                        <span>Chain {entry.chainId}</span>
                        <code>{entry.safe}</code>
                        <span>
                          Original name: <bdi>{displayFileName(entry.name, 60)}</bdi>
                        </span>
                        {entry.needsName ? (
                          <label>
                            Replacement name
                            <input
                              value={repairedNames[index] ?? ""}
                              maxLength={60}
                              required
                              autoComplete="off"
                              onChange={(event) =>
                                setRepairedNames((names) =>
                                  names.map((name, row) =>
                                    row === index ? event.target.value : name,
                                  ),
                                )
                              }
                            />
                          </label>
                        ) : (
                          <span>Name kept unchanged</span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {hasUnsavedBookmarks && (
                    <p role="status">
                      Export JSON for the bookmarks in this tab, then open a fresh page to repair
                      stored names. Repair is blocked so tab-only bookmarks are not lost.
                    </p>
                  )}
                  <button
                    className="button button-dark"
                    type="submit"
                    disabled={hasUnsavedBookmarks || !originalDownloadRequested}
                  >
                    Save repaired names
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      )}
      <details className="disclosure browser-data-import" data-testid="browser-data-import">
        <summary>Import a Safu browser-data file</summary>
        <label className="browser-data-file">
          <span>Choose JSON file</span>
          <input
            ref={fileInput}
            data-testid="browser-data-file"
            type="file"
            accept="application/json,.json"
            disabled={reading}
            onChange={(event) => void chooseFile(event)}
          />
        </label>
        <p className="field-note">
          Import adds missing entries. Nothing is written until you review and apply it.
        </p>
      </details>
      {reading && <p role="status">Reading browser data…</p>}
      {preview && (
        <div className="browser-data-preview" data-testid="browser-data-preview">
          <h3>Import preview</h3>
          <dl className="facts">
            <div>
              <dt>Saved Safes</dt>
              <dd>
                {preview.additions.safes} new · {preview.unchanged.safes} unchanged
              </dd>
            </div>
            <div>
              <dt>Contacts</dt>
              <dd>
                {preview.additions.contacts} new · {preview.unchanged.contacts} unchanged
              </dd>
            </div>
          </dl>
          {preview.conflicts.length > 0 && (
            <>
              <details className="disclosure">
                <summary>{preview.conflicts.length} name conflicts</summary>
                <ul>
                  {preview.conflicts.map((conflict) => (
                    <li key={conflict.identity}>
                      <span>
                        {conflict.kind === "safe" ? "Safe" : "Contact"} · chain {conflict.chainId}
                      </span>
                      <code>{conflict.address}</code>
                      <span>
                        Keep “{conflict.currentName}” · imported “{conflict.importedName}”
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
              <label className="browser-data-conflicts">
                <input
                  data-testid="replace-browser-data-names"
                  type="checkbox"
                  checked={replaceNames}
                  onChange={(event) => setReplaceNames(event.target.checked)}
                />
                Use imported names for all listed conflicts
              </label>
            </>
          )}
          <div className="browser-data-actions">
            <button
              className="button button-dark"
              data-testid="apply-browser-data"
              type="button"
              onClick={apply}
              disabled={importUnavailable}
            >
              Apply import
            </button>
            <button className="text-button" type="button" onClick={resetPreview}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="inline-error" role="alert" data-testid="browser-data-error">
          {error}
        </p>
      )}
      {status && (
        <p className="browser-data-status" role="status" data-testid="browser-data-status">
          {status}
        </p>
      )}
      <p className="browser-data-boundary">
        Export JSON excludes transactions, approvals, activity, wallet sessions and provider
        settings. Each browser keeps its own copy.
      </p>
    </section>
  );
}
