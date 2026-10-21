import { useMemo } from "react";
import type { SafeStateSnapshot } from "@safu/core";
import { keccak256, stringToHex } from "viem";

type Props = Pick<SafeStateSnapshot, "chainId" | "safe"> & { className?: string };

function tile(shape: number) {
  switch (shape) {
    case 0:
      return "M0 0H12V12A12 12 0 0 1 0 0Z";
    case 1:
      return "M0 0H12V6A6 6 0 0 1 0 6Z";
    case 2:
      return "M0 0H12L0 12Z";
    default:
      return "M6 0A6 6 0 1 1 6 12A6 6 0 1 1 6 0Z";
  }
}

export function AccountIcon({ chainId, safe, className }: Props) {
  const identity = safe.toLowerCase();
  const seed = useMemo(
    () => keccak256(stringToHex(`safu/account-icon/v2:${chainId}:${identity}`)),
    [chainId, identity],
  );
  const byte = (index: number) => Number.parseInt(seed.slice(2 + index * 2, 4 + index * 2), 16);
  // A diagonal pair or three cells keep the silhouette across both grid axes.
  const omitted = byte(9) % 4;
  const secondOmitted = 3 - omitted;
  const sparse = byte(11) % 2 === 0;
  const cells = [0, 1, 2, 3].filter(
    (index) => index !== omitted && (!sparse || index !== secondOmitted),
  );
  const anchor = byte(12) % cells.length;
  const secondary = (anchor + 1) % cells.length;

  return (
    <svg
      className={className}
      viewBox="0 0 48 48"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <g fill="currentColor">
        {cells.map((index, position) => {
          const value = byte(index + 1);
          const tone = byte(index + 5) % 3;
          return (
            <g
              key={index}
              transform={`translate(${6 + (index % 2) * 20} ${6 + Math.floor(index / 2) * 20}) scale(${4 / 3}) rotate(${((value >> 2) % 4) * 90} 6 6)`}
              fillOpacity={
                position === anchor || tone === 0
                  ? 0.8
                  : position === secondary || tone === 1
                    ? 0.5
                    : 0.26
              }
            >
              <path d={tile(value % 4)} />
            </g>
          );
        })}
      </g>
    </svg>
  );
}
