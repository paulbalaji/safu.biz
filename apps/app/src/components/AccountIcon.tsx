import { useMemo } from "react";
import type { SafeStateSnapshot } from "@safu/core";
import { keccak256, stringToHex } from "viem";

type Props = Pick<SafeStateSnapshot, "chainId" | "safe"> & { className?: string };

function palette(family: number) {
  switch (family) {
    case 0:
      return { background: "#e4eadc", dark: "#28523b", medium: "#65856a", light: "#a9bc89" };
    case 1:
      return { background: "#dfe9e5", dark: "#254c54", medium: "#5c8c89", light: "#a3bca4" };
    case 2:
      return { background: "#eee5d4", dark: "#685028", medium: "#a68a4b", light: "#cbb783" };
    case 3:
      return { background: "#efe1d9", dark: "#784d3e", medium: "#b77d64", light: "#d3ad8d" };
    case 4:
      return { background: "#e2e5ec", dark: "#3e4b6a", medium: "#7885a1", light: "#afb8c8" };
    default:
      return { background: "#e9e1e8", dark: "#60455e", medium: "#95738b", light: "#bca8b3" };
  }
}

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
    () => keccak256(stringToHex(`safu/account-icon/v1:${chainId}:${identity}`)),
    [chainId, identity],
  );
  const byte = (index: number) => Number.parseInt(seed.slice(2 + index * 2, 4 + index * 2), 16);
  const colors = palette(byte(0) % 6);

  return (
    <svg
      className={className}
      viewBox="0 0 48 48"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="48" height="48" fill={colors.background} />
      {Array.from({ length: 9 }, (_, index) => {
        const value = byte(index + 1);
        const color = byte(index + 10) % 3;
        return (
          <g
            key={index}
            transform={`translate(${6 + (index % 3) * 12} ${6 + Math.floor(index / 3) * 12}) rotate(${((value >> 2) % 4) * 90} 6 6)`}
            fill={color === 0 ? colors.dark : color === 1 ? colors.medium : colors.light}
          >
            <path d={tile(value % 4)} />
          </g>
        );
      })}
    </svg>
  );
}
