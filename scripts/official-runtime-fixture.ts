import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { keccak256, type Hex } from "viem";
import { z } from "zod";
import type { SafeVersion } from "@safu/core";

const runtimeProvenanceSchema = z.object({
  runtimes: z.array(
    z.object({
      version: z.enum(["1.3.0", "1.4.1", "1.5.0"]),
      contract: z.enum([
        "GnosisSafe",
        "GnosisSafeL2",
        "GnosisSafeProxy",
        "Safe",
        "SafeL2",
        "SafeProxy",
      ]),
      runtimeBytes: z.number().int().positive(),
      runtimeCodeHash: z.string().regex(/^0x[a-f0-9]{64}$/),
      artifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ),
});

const officialArtifactSchema = z.object({
  contractName: z.string().min(1),
  bytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
  deployedBytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
});

export type AttestedSafeVersion = Exclude<SafeVersion, "1.4.0">;

export interface OfficialContractFixture {
  bytecode: Hex;
  runtime: Hex;
  runtimeCodeHash: Hex;
}

export interface OfficialRuntimeFixture {
  singleton: OfficialContractFixture;
  proxy: OfficialContractFixture;
}

export async function officialRuntimeFixture(
  version: AttestedSafeVersion,
  layer: "base" | "L2",
): Promise<OfficialRuntimeFixture> {
  const prefix = version === "1.3.0" ? "GnosisSafe" : "Safe";
  const singletonContract = `${prefix}${layer === "L2" ? "L2" : ""}`;
  const proxyContract = `${prefix}Proxy`;
  const provenance = runtimeProvenanceSchema.parse(
    JSON.parse(await readFile(resolve("docs/contracts-runtime-provenance.json"), "utf8")),
  );

  async function readArtifact(contract: string): Promise<OfficialContractFixture> {
    const entries = provenance.runtimes.filter(
      (candidate) => candidate.version === version && candidate.contract === contract,
    );
    assert.equal(entries.length, 1, `Exact official ${version} ${contract} provenance entry`);
    const [entry] = entries;
    if (!entry) throw new Error(`Missing official ${version} ${contract} provenance`);
    const path = resolve(`contracts/artifacts/safe-${version}/${contract}.json`);
    const bytes = await readFile(path);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      entry.artifactSha256,
      `Official ${version} ${contract} artifact provenance`,
    );
    const artifact = officialArtifactSchema.parse(JSON.parse(bytes.toString("utf8")));
    assert.equal(artifact.contractName, contract);
    const bytecode: Hex = `0x${artifact.bytecode.slice(2)}`;
    const runtime: Hex = `0x${artifact.deployedBytecode.slice(2)}`;
    assert.equal((runtime.length - 2) / 2, entry.runtimeBytes);
    assert.equal(keccak256(runtime), entry.runtimeCodeHash);
    return { bytecode, runtime, runtimeCodeHash: entry.runtimeCodeHash as Hex };
  }

  const [singleton, proxy] = await Promise.all([
    readArtifact(singletonContract),
    readArtifact(proxyContract),
  ]);
  return { singleton, proxy };
}
