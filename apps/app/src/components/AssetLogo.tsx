import { chainLogoPath, nativeAssetLogoPath, tokenLogoPath } from "../logo-catalog.js";
import "./AssetLogo.css";

function Logo({ src, className }: { src: string | undefined; className?: string | undefined }) {
  return (
    <span className={`asset-logo${className ? ` ${className}` : ""}`} aria-hidden="true">
      {src && (
        <img
          key={src}
          src={src}
          width="20"
          height="20"
          alt=""
          draggable={false}
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
      )}
    </span>
  );
}

export function ChainLogo({
  chainId,
  className,
}: {
  chainId: number;
  className?: string | undefined;
}) {
  return <Logo src={chainLogoPath(chainId)} className={className} />;
}

export function NativeAssetLogo({
  chainId,
  className,
}: {
  chainId: number;
  className?: string | undefined;
}) {
  return <Logo src={nativeAssetLogoPath(chainId)} className={className} />;
}

export function TokenLogo({
  chainId,
  token,
  className,
}: {
  chainId: number;
  token: string;
  className?: string | undefined;
}) {
  return <Logo src={tokenLogoPath(chainId, token)} className={className} />;
}
