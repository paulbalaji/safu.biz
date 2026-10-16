import type { Address, EIP1193Provider } from "viem";
import { safeTransactionSchema } from "@safu/core";
import { z } from "zod";

declare global {
  interface Window {
    ethereum?: unknown;
  }
}

export const MAX_INSTALLED_WALLETS = 16;
export type WalletChangeEvent = "accountsChanged" | "chainChanged";
const eventAccounts = z.array(z.string().length(42).pipe(safeTransactionSchema.shape.to));
const eventChain = z
  .string()
  .max(66)
  .regex(/^0x[0-9a-fA-F]+$/)
  .transform((value) => BigInt(value))
  .refine((value) => value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER));

/** Keeps only discovery UI, never signing or execution readiness. */
export function preservesImportOwner(
  event: WalletChangeEvent,
  payload: unknown,
  currentOwner: Address,
): boolean {
  try {
    if (event === "chainChanged") {
      if (typeof payload !== "string" || payload.length > 66) return false;
      return eventChain.safeParse(payload).success;
    }
    if (!Array.isArray(payload) || payload.length === 0 || payload.length > 256) return false;
    const accounts = eventAccounts.safeParse(payload);
    return accounts.success && accounts.data[0] === currentOwner;
  } catch {
    // A throwing provider payload is also an invalid notification, not identity evidence.
    return false;
  }
}
function readable(value: string) {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (
      code !== undefined &&
      (code < 32 ||
        (code >= 127 && code <= 159) ||
        (code >= 8234 && code <= 8238) ||
        (code >= 8294 && code <= 8297))
    )
      return false;
  }
  return true;
}
const printable = z.string().trim().min(1).refine(readable);
const infoSchema = z.object({
  uuid: z.uuidv4().transform((value) => value.toLowerCase()),
  name: z.string().max(80).pipe(printable),
  rdns: z.string().max(255).pipe(printable),
});
export interface InstalledWallet {
  readonly id: string;
  readonly name: string;
  readonly rdns?: string;
  readonly kind: "announced" | "legacy";
  readonly provider: EIP1193Provider;
}
export interface WalletDiscoverySnapshot {
  wallets: readonly InstalledWallet[];
  warning?: string;
}
export interface WalletDiscovery {
  request(): void;
  stop(): void;
}

function isProvider(value: unknown): value is EIP1193Provider {
  return (
    typeof value === "object" &&
    value !== null &&
    "request" in value &&
    typeof value.request === "function"
  );
}

/** EIP-6963 metadata is self-asserted. Icons are deliberately never read or rendered. */
export function discoverWallets(
  target: EventTarget,
  legacy: () => unknown,
  changed: (snapshot: WalletDiscoverySnapshot) => void,
): WalletDiscovery {
  let wallets: InstalledWallet[] = [];
  const uuids = new Map<string, EIP1193Provider>();
  let stopped = false;
  let warning: string | undefined;
  const notify = () => changed({ wallets: [...wallets], ...(warning ? { warning } : {}) });
  function warn(message: string) {
    if (warning) return;
    warning = message;
    notify();
  }
  function add(provider: EIP1193Provider, metadata?: z.infer<typeof infoSchema>) {
    const existing = wallets.findIndex((wallet) => wallet.provider === provider);
    if (metadata) {
      const previous = uuids.get(metadata.uuid);
      if (previous && previous !== provider) {
        warn(
          "Conflicting wallet announcements were ignored. Wallet names are not verified identities.",
        );
        return;
      }
      if (existing >= 0) {
        const current = wallets[existing];
        if (current?.kind === "legacy") {
          uuids.set(metadata.uuid, provider);
          wallets[existing] = Object.freeze({
            ...current,
            kind: "announced",
            name: metadata.name,
            rdns: metadata.rdns,
          });
          notify();
        }
        return;
      }
    } else if (existing >= 0) return;
    if (wallets.length >= MAX_INSTALLED_WALLETS) {
      warn(
        "Only the first 16 installed wallets are shown. Disable unused wallet extensions if yours is missing.",
      );
      return;
    }
    if (metadata) uuids.set(metadata.uuid, provider);
    wallets = [
      ...wallets,
      Object.freeze({
        id: `wallet-${wallets.length + 1}`,
        provider,
        name: metadata?.name ?? "Legacy browser wallet",
        kind: metadata ? "announced" : "legacy",
        ...(metadata ? { rdns: metadata.rdns } : {}),
      }),
    ];
    notify();
  }
  function announced(event: Event) {
    if (stopped || !(event instanceof CustomEvent)) return;
    try {
      const detail: unknown = event.detail;
      if (
        typeof detail !== "object" ||
        detail === null ||
        !("provider" in detail) ||
        !("info" in detail)
      ) {
        warn(
          "Some wallet announcements could not be displayed. You can refresh wallets or import by address.",
        );
        return;
      }
      const provider: unknown = detail.provider;
      const parsed = infoSchema.safeParse(detail.info);
      if (!isProvider(provider) || !parsed.success) {
        warn(
          "Some wallet announcements could not be displayed. You can refresh wallets or import by address.",
        );
        return;
      }
      add(provider, parsed.data);
    } catch {
      // Accessors on injected, untrusted objects can throw before schema parsing.
      warn(
        "Some wallet announcements could not be displayed. You can refresh wallets or import by address.",
      );
    }
  }
  target.addEventListener("eip6963:announceProvider", announced);
  return {
    request() {
      if (stopped) return;
      target.dispatchEvent(new Event("eip6963:requestProvider"));
      try {
        const provider = legacy();
        if (isProvider(provider)) add(provider);
      } catch {
        warn(
          "The legacy browser wallet is unavailable. Choose an announced wallet or import by address.",
        );
      }
    },
    stop() {
      stopped = true;
      target.removeEventListener("eip6963:announceProvider", announced);
    },
  };
}

/** Keep injected hooks outside React's effect error path, including partial setup. */
export function listenToWallet(
  provider: EIP1193Provider,
  changed: (event: WalletChangeEvent, payload: unknown) => void,
  disconnected: () => void,
  failed: () => void,
): () => void {
  let active = true;
  let reported = false;
  let remove: EIP1193Provider["removeListener"] | undefined;
  const subscriptions: {
    event: "accountsChanged" | "chainChanged" | "disconnect";
    listener: (payload: unknown) => void;
  }[] = [];
  const report = () => {
    if (!reported) {
      reported = true;
      failed();
    }
  };
  function stop() {
    if (!active) return;
    active = false;
    for (const { event, listener } of subscriptions) {
      try {
        remove?.call(provider, event, listener);
      } catch {
        report();
      }
    }
    subscriptions.length = 0;
  }
  try {
    // Snapshot once and preserve the provider receiver. Hooks may be accessors.
    const subscribe = provider.on;
    remove = provider.removeListener;
    if (typeof subscribe !== "function" || typeof remove !== "function") return stop;
    for (const event of ["accountsChanged", "chainChanged", "disconnect"] as const) {
      const listener = (payload: unknown) => {
        if (!active) return;
        if (event === "disconnect") disconnected();
        else changed(event, payload);
      };
      // A throwing hook can have registered its listener before throwing.
      subscriptions.push({ event, listener });
      subscribe.call(provider, event, listener);
    }
  } catch {
    stop();
    report();
  }
  return stop;
}
