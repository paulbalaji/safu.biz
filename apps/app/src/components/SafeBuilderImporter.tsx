import { useEffect, useId, useRef, useState } from "react";
import { parseSafeBuilderJson, SAFE_BUILDER_LIMITS } from "@safu/core/safe-builder";
import type { SafeStateSnapshot } from "@safu/core";
import {
  decodeSafeBuilderFile,
  type BuilderSourceEvidence,
  type ImportedBuilderSource,
} from "../safe-builder-import.js";
import { displayFileName } from "../presentation-text.js";
import "./SafeBuilderImporter.css";

interface Props {
  initiallyOpen: boolean;
  safe: Pick<SafeStateSnapshot, "chainId" | "safe">;
  revision: number;
  disabled: boolean;
  onImport(source: ImportedBuilderSource): boolean;
  onReadingChange?(reading: boolean): void;
}

/** File, drop and paste share the same atomic core parser and stale-work fence. */
export function SafeBuilderImporter(props: Props) {
  return <ScopedSafeBuilderImporter key={`${props.safe.chainId}:${props.safe.safe}`} {...props} />;
}
function ScopedSafeBuilderImporter({
  initiallyOpen,
  safe,
  revision,
  disabled,
  onImport,
  onReadingChange,
}: Props) {
  const [json, setJson] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();
  const pasteId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const importTools = useRef<HTMLDetailsElement>(null);
  const importSummary = useRef<HTMLElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const operation = useRef(0);
  const mounted = useRef(true);
  const current = useRef({ safe, revision, disabled });
  current.current = { safe, revision, disabled };
  const scope = `${safe.chainId}:${safe.safe}`;
  useEffect(() => {
    operation.current++;
    setReading(false);
    onReadingChange?.(false);
  }, [revision, disabled]);

  function readingState(value: boolean) {
    if (
      !value &&
      cancelButton.current &&
      cancelButton.current === document.activeElement &&
      importSummary.current
    ) {
      if (importTools.current?.open && fileInput.current && !fileInput.current.disabled)
        fileInput.current.focus();
      else importSummary.current.focus();
    }
    setReading(value);
    onReadingChange?.(value);
  }

  function active(token: number, expectedRevision: number) {
    return (
      mounted.current &&
      token === operation.current &&
      !current.current.disabled &&
      current.current.revision === expectedRevision &&
      `${current.current.safe.chainId}:${current.current.safe.safe}` === scope
    );
  }
  function importText(text: string, fileName: string) {
    const imported = parseSafeBuilderJson(text, { chainId: safe.chainId, safe: safe.safe });
    return onImport({ text, fileName: displayFileName(fileName, 256), imported });
  }
  function failure(cause: unknown) {
    setError(
      `${cause instanceof Error ? cause.message.slice(0, 240) : "Could not import Safe JSON."} Current transaction kept.`,
    );
  }
  async function importFile(file: File | undefined) {
    if (!file || disabled) return;
    const token = ++operation.current,
      expectedRevision = revision;
    setError(undefined);
    readingState(false);
    if (file.size > SAFE_BUILDER_LIMITS.fileBytes) {
      failure(new Error("Builder files must be at most 128 KiB."));
      return;
    }
    readingState(true);
    try {
      const bytes = await file.arrayBuffer();
      if (!active(token, expectedRevision)) return;
      const text = decodeSafeBuilderFile(bytes);
      importText(text, file.name);
    } catch (cause) {
      if (active(token, expectedRevision)) failure(cause);
    } finally {
      if (mounted.current && token === operation.current) readingState(false);
    }
  }
  function cancelRead() {
    operation.current++;
    readingState(false);
  }
  return (
    <section
      className="safe-builder-import"
      data-testid="safe-builder-import"
      ref={(node) => {
        mounted.current = node !== null;
      }}
    >
      <details
        className="disclosure safe-builder-import-tools"
        data-testid="safe-builder-import-tools"
        ref={importTools}
        open={initiallyOpen}
      >
        <summary ref={importSummary}>Import Safe Builder JSON</summary>
        <div
          className="safe-builder-file"
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (disabled) return;
            if (event.dataTransfer.files.length !== 1) {
              cancelRead();
              failure(new Error("Choose one Safe Transaction Builder JSON file."));
              return;
            }
            void importFile(event.dataTransfer.files[0]);
          }}
        >
          <label>
            <span>{reading ? "Reading Safe JSON…" : "Import Safe Transaction Builder JSON"}</span>
            <input
              ref={fileInput}
              data-testid="batch-builder-file"
              type="file"
              accept=".json,application/json"
              disabled={disabled}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                void importFile(file);
              }}
            />
          </label>
          <p className="field-note">
            Choose or drop one v1.0 JSON file, up to 128 KiB. Calls remain in their original order.
          </p>
        </div>
        <details className="disclosure safe-builder-paste" data-testid="safe-builder-paste">
          <summary>Paste JSON instead</summary>
          <label htmlFor={pasteId}>Safe Transaction Builder JSON</label>
          <textarea
            id={pasteId}
            data-testid="safe-builder-json"
            value={json}
            rows={6}
            spellCheck={false}
            disabled={disabled}
            onChange={(event) => {
              cancelRead();
              const text = event.currentTarget.value;
              if (text.length > SAFE_BUILDER_LIMITS.fileBytes) {
                failure(new Error("Builder JSON must be at most 128 KiB."));
                return;
              }
              setJson(text);
              setError(undefined);
            }}
          />
          <button
            className="button button-light"
            type="button"
            disabled={disabled || !json.trim()}
            onClick={() => {
              cancelRead();
              setError(undefined);
              try {
                importText(json, "pasted-safe-builder.json");
              } catch (cause) {
                failure(cause);
              }
            }}
          >
            Import JSON
          </button>
        </details>
        <p className="field-note">A file with one call opens directly in Review.</p>
      </details>
      {reading && (
        <>
          <p className="field-note" role="status">
            Reading Safe JSON…
          </p>
          <button ref={cancelButton} className="text-button" type="button" onClick={cancelRead}>
            Cancel file read
          </button>
        </>
      )}
      {error && (
        <p className="inline-error" role="alert" data-testid="safe-builder-import-error">
          {error}
        </p>
      )}
    </section>
  );
}

/** Untrusted original evidence, including the checksum's limited meaning. */
export function SafeBuilderProvenance({ source }: { source: BuilderSourceEvidence }) {
  const id = useId();
  return (
    <details className="disclosure safe-builder-source" data-testid="safe-builder-source">
      <summary>
        Builder file · {source.edited ? "Draft edited" : "Original actions"} ·{" "}
        {source.metadata.checksum === "valid" ? "Original checksum valid" : "No checksum"}
      </summary>
      <p>
        Untrusted source: {source.metadata.name} · {source.fileName}
      </p>
      <p className="field-note">
        The original checksum describes the imported file, not this edited draft, deployed behavior
        or Safe authority. Original text stays only in this tab.
      </p>
      <label htmlFor={id}>Original Builder file</label>
      <textarea id={id} data-testid="safe-builder-original" readOnly value={source.text} rows={5} />
    </details>
  );
}
