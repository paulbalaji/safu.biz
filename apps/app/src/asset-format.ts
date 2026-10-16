import { formatUnits } from "viem";

/** Display only: the original integer snapshot remains the transfer input. */
export function assetBalanceLabel(units: string, decimals: number) {
  const exact = formatUnits(BigInt(units), decimals);
  const [integer = "0", fraction = ""] = exact.split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const digits = integer.length > 3 ? 3 : integer !== "0" ? 4 : 6;
  const truncated = fraction
    .slice(digits)
    .split("")
    .some((digit) => digit !== "0");
  const visible = fraction.slice(0, digits).replace(/0+$/, "");
  if (truncated && integer === "0" && !visible) return "<0.000001";
  return `${truncated ? "≈" : ""}${grouped}${visible ? `.${visible}` : ""}`;
}
