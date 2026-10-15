import { useEffect, useRef, useState } from "react";
import type { ConfiguredChains, DiscoveryResponse } from "@safu/core";
import { api, AppError } from "../api.js";
import {
  MAX_SAVED_SAFES,
  upsertSavedSafe,
  type SavedSafe,
  type SavedSafeInput,
} from "../saved-safes.js";
import type { WalletIdentity } from "../wallet.js";
import "./ImportSafes.css";

interface Props {
  owner: WalletIdentity;
  chains: ConfiguredChains["chains"];
  saved: SavedSafe[];
  onImport: (owner: string, safes: SavedSafeInput[]) => Promise<void>;
  onRename: (id: string, name: string) => void;
  onManual: () => void;
}
type Candidate = { chainId: number; safe: string };
const identify = (safe: Candidate) => `${safe.chainId}:${safe.safe}`;
const short = (safe: string) => `${safe.slice(0, 6)}…${safe.slice(-4)}`;
const MAX_DISCOVERY_ROWS = 1000;
const requestSignal = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(15_000)]);

export function ImportSafes({ owner, chains, saved, onImport, onRename, onManual }: Props) {
  const [pages, setPages] = useState<Record<number, DiscoveryResponse>>({});
  const [networks, setNetworks] = useState<number[]>([]);
  const [searching, setSearching] = useState(true);
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [names, setNames] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const searchControl = useRef<AbortController | undefined>(undefined);
  const importControl = useRef<AbortController | undefined>(undefined);
  const pageControls = useRef<Set<AbortController>>(new Set());
  const [loadingPage, setLoadingPage] = useState<number>();

  useEffect(() => {
    const control = new AbortController();
    searchControl.current = control;
    async function search() {
      try {
        const supported = await api.discoveryChains(requestSignal(control.signal));
        if (control.signal.aborted) return;
        const ids = supported.chainIds.filter((id) => chains.some((chain) => chain.chainId === id));
        ids.sort((a, b) => Number(b === owner.chainId) - Number(a === owner.chainId));
        setNetworks(ids);
        async function visit(index: number): Promise<void> {
          if (control.signal.aborted) return;
          const chainId = ids[index];
          if (chainId === undefined) return;
          const result = await api.discover(
            chainId,
            owner.account,
            0,
            requestSignal(control.signal),
          );
          if (control.signal.aborted) return;
          if (result.owner !== owner.account || result.chainId !== chainId)
            throw new AppError("The discovery result does not match this wallet or network.");
          setPages((previous) => ({ ...previous, [chainId]: result }));
          if (result.status === "rate_limited") {
            setMessage(
              "Discovery has reached its limit. Your results are still available; you can also import by address.",
            );
            return;
          }
          // One in-flight page, paced below the public index's request limit.
          await new Promise<void>((resolve) => setTimeout(resolve, 600));
          return visit(index + 1);
        }
        await visit(0);
      } catch (failure) {
        if (!control.signal.aborted)
          setError(
            failure instanceof AppError
              ? failure.message
              : "Discovery is unavailable. You can still import by address.",
          );
      } finally {
        if (!control.signal.aborted) setSearching(false);
      }
    }
    void search();
    return () => {
      control.abort();
      importControl.current?.abort();
      for (const request of pageControls.current) request.abort();
    };
  }, [owner.account, owner.chainId, chains]);

  const candidates = new Map<string, Candidate>();
  for (const page of Object.values(pages))
    for (const safe of page.safes)
      candidates.set(identify({ chainId: page.chainId, safe }), { chainId: page.chainId, safe });
  // Existing imports are editable in the same list, regardless of index availability.
  for (const entry of saved) candidates.set(entry.id, entry);
  const rows = [...candidates.values()];
  const checkedNetworks = Object.values(pages).filter((page) => page.status === "ok").length;
  const failedNetworks = Object.values(pages).filter((page) => page.status !== "ok").length;
  const savedById = new Map(saved.map((entry) => [entry.id, entry]));
  const nameFor = (entry: Candidate) =>
    names[identify(entry)] ?? savedById.get(identify(entry))?.name ?? `Safe ${short(entry.safe)}`;
  const remaining = MAX_SAVED_SAFES - saved.length;

  async function more(chainId: number, offset: number) {
    if (rows.length >= MAX_DISCOVERY_ROWS) {
      setMessage("The discovery list is full. You can import other Safes by address.");
      return;
    }
    const control = new AbortController();
    pageControls.current.add(control);
    setLoadingPage(chainId);
    setError(undefined);
    try {
      const result = await api.discover(
        chainId,
        owner.account,
        offset,
        requestSignal(control.signal),
      );
      if (control.signal.aborted) return;
      if (result.owner !== owner.account || result.chainId !== chainId)
        throw new AppError("The discovery result does not match this wallet or network.");
      if (result.status !== "ok")
        throw new AppError("More results could not be loaded. Try again later.");
      setPages((previous) => ({
        ...previous,
        [chainId]: {
          ...result,
          safes: [...new Set([...(previous[chainId]?.safes ?? []), ...result.safes])],
        },
      }));
    } catch (failure) {
      if (!control.signal.aborted)
        setError(failure instanceof AppError ? failure.message : "Could not load more Safes.");
    } finally {
      pageControls.current.delete(control);
      if (!control.signal.aborted) setLoadingPage(undefined);
    }
  }

  async function importSelected() {
    if (importing || selected.size === 0) return;
    setError(undefined);
    setMessage(undefined);
    const control = new AbortController();
    importControl.current = control;
    setImporting(true);
    const imported: SavedSafeInput[] = [];
    const failures: string[] = [];
    try {
      const chosen = rows.filter(
        (entry) => selected.has(identify(entry)) && !savedById.has(identify(entry)),
      );
      if (chosen.length > remaining)
        throw new AppError(`There is room for ${remaining} more Safes. Select fewer accounts.`);
      const inputs = chosen.map((entry) => {
        const [validated] = upsertSavedSafe([], { ...entry, name: nameFor(entry) });
        if (!validated) throw new AppError("Choose a name for each selected Safe.");
        return { chainId: validated.chainId, safe: validated.safe, name: validated.name };
      });
      async function verify(index: number): Promise<void> {
        if (control.signal.aborted) return;
        const batch = inputs.slice(index, index + 4);
        if (batch.length === 0) return;
        const response = await api.verifyImports(
          { owner: owner.account, safes: batch.map(({ chainId, safe }) => ({ chainId, safe })) },
          requestSignal(control.signal),
        );
        if (control.signal.aborted) return;
        if (response.owner !== owner.account || response.results.length !== batch.length)
          throw new AppError("The ownership check did not match the selected accounts.");
        const expected = new Map(batch.map((entry) => [identify(entry), entry]));
        for (const result of response.results) {
          const entry = expected.get(identify(result));
          if (!entry) throw new AppError("The ownership check returned an unexpected account.");
          expected.delete(identify(result));
          if (
            result.status === "verified" &&
            result.state.safe === entry.safe &&
            result.state.chainId === entry.chainId &&
            result.state.owners.includes(owner.account)
          )
            imported.push(entry);
          else
            failures.push(
              `${short(entry.safe)}: ${result.status === "not_owner" ? "this wallet is no longer an owner" : result.status === "unsupported" ? "unsupported account version" : "could not check ownership"}`,
            );
        }
        return verify(index + 4);
      }
      await verify(0);
      if (control.signal.aborted) return;
      if (imported.length > 0) await onImport(owner.account, imported);
      if (control.signal.aborted) return;
      setSelected(new Set());
      setMessage(
        `${imported.length} ${imported.length === 1 ? "Safe imported" : "Safes imported"}.`,
      );
      if (failures.length) setError(failures.join(". "));
    } catch (failure) {
      if (!control.signal.aborted)
        setError(
          failure instanceof AppError
            ? failure.message
            : "Import stopped. No unchecked Safe was saved.",
        );
    } finally {
      if (!control.signal.aborted) setImporting(false);
    }
  }

  function saveName(entry: Candidate) {
    try {
      onRename(identify(entry), nameFor(entry));
      setMessage("Safe name saved.");
      setError(undefined);
    } catch (failure) {
      setError(failure instanceof AppError ? failure.message : "Could not save this name.");
    }
  }

  return (
    <section className="discovery-view" data-testid="discovery-view">
      <p className="eyebrow">YOUR WALLET</p>
      <h1 tabIndex={-1}>Import Safes</h1>
      <p className="discovery-owner">
        <code>{owner.account}</code>
      </p>
      <p className="discovery-intro">
        Choose the Safes you want in this browser and give them names you recognise.
      </p>
      <div className="discovery-toolbar">
        <p role="status" data-testid="discovery-progress">
          {searching
            ? `Searching networks · ${Object.keys(pages).length} / ${networks.length || "…"}`
            : `Checked ${checkedNetworks} of ${networks.length} networks`}
        </p>
        <button className="button button-light" onClick={onManual} disabled={importing}>
          Import by address
        </button>
      </div>
      {error && (
        <p className="message error-message" role="alert" data-testid="discovery-error">
          {error}
        </p>
      )}
      {failedNetworks > 0 && (
        <p className="message" role="status" data-testid="discovery-partial">
          {failedNetworks} {failedNetworks === 1 ? "network could" : "networks could"} not be
          checked. Results are incomplete. You can still import by address.
        </p>
      )}
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
      <div className="discovery-list">
        {rows.map((entry) => {
          const id = identify(entry);
          const existing = savedById.get(id);
          const network =
            chains.find((chain) => chain.chainId === entry.chainId)?.name ??
            `Chain ${entry.chainId}`;
          return (
            <div className="discovery-row" key={id} data-testid="discovery-row" data-safe-id={id}>
              <input
                type="checkbox"
                aria-label={`Import ${network} ${entry.safe}`}
                checked={existing !== undefined || selected.has(id)}
                disabled={
                  importing ||
                  existing !== undefined ||
                  (!selected.has(id) && selected.size >= remaining)
                }
                onChange={(event) =>
                  setSelected((previous) => {
                    const next = new Set(previous);
                    if (event.target.checked) next.add(id);
                    else next.delete(id);
                    return next;
                  })
                }
              />
              <div className="discovery-account">
                <strong>{network}</strong>
                <code>{entry.safe}</code>
                <span>{existing ? "Imported" : "Ownership checked when you import"}</span>
              </div>
              <div className="discovery-alias">
                <label htmlFor={`alias-${id}`}>Safe name</label>
                <input
                  id={`alias-${id}`}
                  aria-label={`Name for ${network} ${entry.safe}`}
                  value={nameFor(entry)}
                  maxLength={60}
                  disabled={importing}
                  onChange={(event) =>
                    setNames((previous) => ({ ...previous, [id]: event.target.value }))
                  }
                />
                {existing && nameFor(entry) !== existing.name && (
                  <button
                    className="text-button"
                    onClick={() => saveName(entry)}
                    disabled={importing}
                  >
                    Save name
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {!rows.length && !searching && (
          <p className="discovery-empty">
            {checkedNetworks === 0
              ? "Automatic discovery could not check any networks. Import an existing Safe by address or try again later."
              : "No Safes found on the networks checked. You can still import an existing Safe by address."}
          </p>
        )}
      </div>
      {Object.values(pages)
        .filter((page) => page.nextOffset !== null)
        .map((page) => (
          <button
            key={page.chainId}
            className="text-button discovery-more"
            disabled={loadingPage !== undefined || searching || importing}
            onClick={() => {
              if (page.nextOffset !== null) void more(page.chainId, page.nextOffset);
            }}
          >
            Load more on{" "}
            {chains.find((chain) => chain.chainId === page.chainId)?.name ?? page.chainId}
          </button>
        ))}
      <div className="discovery-actions">
        <p>
          {selected.size} selected · {remaining} spaces available
        </p>
        <button
          className="button button-dark"
          data-testid="import-selected"
          disabled={selected.size === 0 || importing}
          onClick={() => void importSelected()}
        >
          {importing
            ? "Checking ownership…"
            : `Import ${selected.size || "selected"} ${selected.size === 1 ? "Safe" : "Safes"}`}
        </button>
      </div>
      <details className="discovery-coverage">
        <summary>Network coverage and discovery</summary>
        <p>
          Discovery uses Safe’s public index to suggest accounts. Selected accounts are checked
          onchain before import. Afterwards, normal account reads and approvals do not use that
          index.
        </p>
        <p>
          Results can be incomplete or delayed. Accounts owned indirectly through another Safe are
          not expanded automatically.
        </p>
        <ul>
          {chains.map((chain) => {
            const page = pages[chain.chainId];
            return (
              <li key={chain.chainId}>
                <span>{chain.name}</span>
                <span>
                  {page?.status === "ok"
                    ? `${page.safes.length} found${page.nextOffset !== null ? ", more available" : ""}`
                    : page?.status === "rate_limited"
                      ? "Discovery limit reached"
                      : page?.status === "unavailable"
                        ? "Discovery unavailable"
                        : networks.includes(chain.chainId)
                          ? searching
                            ? "Waiting"
                            : "Not searched"
                          : "Import by address"}
                </span>
              </li>
            );
          })}
        </ul>
      </details>
    </section>
  );
}
