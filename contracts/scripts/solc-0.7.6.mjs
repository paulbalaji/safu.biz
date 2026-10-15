#!/usr/bin/env node
import { readFileSync } from "node:fs";
import solc from "solc";

// Official solc-js uses the same Solidity compiler on Apple Silicon and Linux.
// Forge supplies every source in standard JSON; no filesystem import callback
// or source rewriting is allowed here.
const compilerVersion = solc.version();
if (compilerVersion !== "0.7.6+commit.7338295f.Emscripten.clang")
  throw new Error(`Expected the pinned Solidity 0.7.6 compiler, got ${compilerVersion}`);

const compilerArguments = process.argv.slice(2);
if (compilerArguments.length === 1 && compilerArguments[0] === "--version") {
  process.stdout.write(
    `solc, the solidity compiler commandline interface\nVersion: ${compilerVersion}\n`,
  );
} else {
  const standardJson = compilerArguments.filter((argument) => argument === "--standard-json");
  if (standardJson.length !== 1) throw new Error("Expected one --standard-json request");
  const allowed = new Set(["--allow-paths", "--base-path", "--include-path"]);
  function validateArguments(index) {
    if (index >= compilerArguments.length) return;
    const argument = compilerArguments[index];
    if (argument === "--standard-json") return validateArguments(index + 1);
    if (
      !allowed.has(argument) ||
      !compilerArguments[index + 1] ||
      compilerArguments[index + 1].startsWith("--")
    )
      throw new Error(`Unsupported compiler argument: ${argument}`);
    return validateArguments(index + 2);
  }
  validateArguments(0);
  process.stdout.write(solc.compile(readFileSync(0, "utf8")));
}
