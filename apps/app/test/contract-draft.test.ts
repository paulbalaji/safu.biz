import { describe, expect, it } from "vitest";
import {
  changeContractTarget,
  changeContractValue,
  emptyContractDraft,
} from "../src/contract-draft.js";

describe("bounded contract form draft", () => {
  it("clears dependent function/values when the target is edited", () => {
    const previous = {
      ...emptyContractDraft(),
      target: "old",
      signature: "foo(string)",
      values: ["old"],
    };
    expect(changeContractTarget(previous, "new")).toEqual({
      target: "new",
      evidence: undefined,
      signature: "",
      values: [],
    });
    expect(previous.values).toEqual(["old"]);
  });
  it("refuses oversized target edits instead of truncating them", () => {
    expect(() => changeContractTarget(emptyContractDraft(), "x".repeat(129))).toThrow(/address/);
  });
  it("preserves exact strings and explicit false independently of unset", () => {
    const string = "  NEXT\n";
    const next = changeContractValue([undefined, undefined], ["string", "bool"], 0, string);
    expect(next).toEqual([string, undefined]);
    expect(changeContractValue(next, ["string", "bool"], 1, false)).toEqual([string, false]);
  });
  it("bounds aggregate UTF-8 bytes before keeping a pasted edit", () => {
    const previous = ["é".repeat(2048), ""];
    expect(() => changeContractValue(previous, ["string", "string"], 1, "a")).toThrow(/4 KiB/);
    expect(previous[1]).toBe("");
    expect(changeContractValue([""], ["string"], 0, "é".repeat(2048))).toEqual(["é".repeat(2048)]);
  });
  it("counts raw bytes and string data together without rounding input", () => {
    const previous = ["0x" + "ff".repeat(4095), ""];
    expect(changeContractValue(previous, ["bytes", "string"], 1, "x")[1]).toBe("x");
    expect(() => changeContractValue(previous, ["bytes", "string"], 1, "xx")).toThrow(/in total/);
    expect(changeContractValue([""], ["bytes"], 0, "0x1")).toEqual(["0x1"]);
  });
  it("refuses enormous scalar/unknown-index edits before allocating new retained state", () => {
    expect(() => changeContractValue(["7"], ["uint256"], 0, "1".repeat(100_000))).toThrow(
      /previous value/,
    );
    expect(() => changeContractValue([], ["bool"], 1, true)).toThrow(/function/);
    expect(() =>
      changeContractValue(
        [],
        Array.from({ length: 17 }, () => "bool"),
        0,
        true,
      ),
    ).toThrow(/function/);
  });
});
