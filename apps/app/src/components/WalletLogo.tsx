import type { InstalledWallet } from "../wallet-providers.js";

function logoPath(rdns: string | undefined): string | undefined {
  switch (rdns) {
    case "io.rabby":
      return "/wallets/rabby.svg";
    case "app.keplr":
      return "/wallets/keplr.svg";
    case "com.okex.wallet":
      return "/wallets/okx.svg";
    case "app.phantom":
      return "/wallets/phantom.svg";
    case "io.metamask":
      return "/wallets/metamask.svg";
    case "com.coinbase.wallet":
      return "/wallets/coinbase.svg";
    default:
      return undefined;
  }
}

/** Curated local artwork is a visual hint, never proof of an extension's identity. */
export function WalletLogo({
  kind,
  rdns,
}: {
  kind: InstalledWallet["kind"];
  rdns: string | undefined;
}) {
  const src = kind === "announced" ? logoPath(rdns) : undefined;
  return (
    <span className="wallet-choice-logo" aria-hidden="true">
      {src ? (
        <img src={src} width="32" height="32" alt="" draggable={false} />
      ) : (
        <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" focusable="false">
          <path d="M4 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2H5a1 1 0 0 1 0-2h14V4H4Zm12 9h4v4h-4a2 2 0 1 1 0-4Z" />
        </svg>
      )}
    </span>
  );
}
