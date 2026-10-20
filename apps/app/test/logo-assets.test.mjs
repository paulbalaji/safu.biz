import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../public/logos");
const expected = new Map([
  [
    "chains/ethereum.svg",
    { bytes: 1078, sha256: "916a78180a89d702a99e0aa0b565e1d14a618c1258a0843d65cfa7dd60e2fe03" },
  ],
  [
    "chains/base.svg",
    { bytes: 663, sha256: "e86186e92212e21c37c5b310b5592f0799d91f0f25af5b500ab887ae52aa083d" },
  ],
  [
    "chains/arbitrum-one.svg",
    { bytes: 1408, sha256: "eb72e01ba3a06c2a201f544a054d23e066aa3af4e29f3d3cbbc779de7c6992c1" },
  ],
  [
    "chains/optimism.svg",
    { bytes: 1222, sha256: "65174aa53693e695d82220b4948567d952ccd3696e15779d7d3f1476b5f57a1f" },
  ],
  [
    "chains/polygon.svg",
    { bytes: 1152, sha256: "f74aa53aa78680ce917d9e8fc9af373ddd4158fddb3b7fe2a31650c48443cbef" },
  ],
  [
    "chains/binance-smart-chain.svg",
    { bytes: 1000, sha256: "f2876df893d77356e77fc4fda493b8e5fe065f1a1908d1441f75fae0a340981d" },
  ],
  [
    "chains/avalanche.svg",
    { bytes: 1063, sha256: "f270ccc32e31432b49455fb6ee22b49d307de2e870a773c548eda7131709177e" },
  ],
  [
    "chains/gnosis.svg",
    { bytes: 1299, sha256: "d359cee72db557d026d8a18da4ba828f4557d41a0bf02c3f76a5432758bed4d0" },
  ],
  [
    "chains/hyper-evm.svg",
    { bytes: 716, sha256: "ae559c0234ddd7c991ef7bf295e56eb3c3e49535e86b6c54cf542dd49de7161e" },
  ],
  [
    "chains/robinhood.svg",
    { bytes: 1026, sha256: "e6fc53071a10b81a2b308867dda9c8375bb90bdb16a0725d6c600e735f0e4bc5" },
  ],
  [
    "chains/monad.svg",
    { bytes: 552, sha256: "83fb677a61395744439cba444db0bf8a25f7566268229f9f6a693d42fae2de4a" },
  ],
  [
    "chains/unichain.svg",
    { bytes: 480, sha256: "3cfb054daa07f4b917291399ab85671302e311d36fdfbc27a9e421761d77d4c9" },
  ],
  [
    "chains/linea.svg",
    { bytes: 521, sha256: "07f90d765d65475a8129ae38a7f1d77f2d5e53ccefed992c1d98d1a4cd9672f6" },
  ],
  [
    "chains/scroll.svg",
    { bytes: 1495, sha256: "93f1da803209c0b038a8ca50f8ab012f3e8d799a0e6857af528c630591a3976f" },
  ],
  [
    "chains/zksync.svg",
    { bytes: 507, sha256: "d4b617382be0dbf797e808861266897c8b051af5870418cf1b9693a68b88a520" },
  ],
  [
    "chains/mantle.svg",
    { bytes: 2248, sha256: "f2b0e7d361254633f287cca0a2a4e87c622013b7a7083c102d545d4ff81db2aa" },
  ],
  [
    "chains/sonic.svg",
    { bytes: 1107, sha256: "5786e63c6f7058bf203bb8ae9c702903c44e05d093894c2c54239d2bc40a1d9e" },
  ],
  [
    "chains/berachain.svg",
    { bytes: 3187, sha256: "685cfbe737ecacd10843fd89b80c63aecd5190d6a7c4e09d1cdaf6c9cb16a4e9" },
  ],
  [
    "chains/ink.svg",
    { bytes: 1009, sha256: "c3cf821c500122fbbfa77dbb89e247735c2c9e934ed15e7cecf834b238b080d3" },
  ],
  [
    "chains/world.svg",
    { bytes: 1303, sha256: "cc49d0af785652f88a619bcf0d7801b203e5d3b3d60253bcc8df38165889099f" },
  ],
  [
    "chains/soneium.svg",
    { bytes: 810, sha256: "bd2d8d8adaebf0213e09ba5efc3d8a012ef89c47b670e63c54eeda52d849011b" },
  ],
  [
    "chains/plasma.svg",
    { bytes: 3164, sha256: "67e804dc7992d0ee48bea47f13ad00d99e35128ba9dbe627a1b0a6aad74074aa" },
  ],
  [
    "chains/katana.svg",
    { bytes: 851, sha256: "ae383cb4c765c12f35574b4d1a78de3e796da52e8a8603f75487a02ba4feb311" },
  ],
  [
    "chains/blast.svg",
    { bytes: 621, sha256: "8ab15f68aa7d1eb96c5e79a4f4bc06f17d6b8972dd9206c274310934f430ad70" },
  ],
  [
    "tokens/hyper-ethereum.svg",
    { bytes: 1756, sha256: "7536e3358354904c920bcd03c3faede4ec806c7df7a278dc81b68aadffb8b570" },
  ],
  [
    "tokens/dai.svg",
    { bytes: 740, sha256: "8a3ecc9a77608b22acc45ea3467118a1bade8c22f61b8a5e7fb38e32f7353494" },
  ],
  [
    "tokens/eth.svg",
    { bytes: 1067, sha256: "c442895c44717422002af95eb09cd7b1482a1163dbd2cd1101b9426de9dabd24" },
  ],
]);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

async function svgInventory() {
  const paths = [];
  const directories = await Promise.all(
    ["chains", "tokens"].map(async (directory) => ({
      directory,
      entries: await readdir(join(root, directory)),
    })),
  );
  for (const { directory, entries } of directories)
    for (const name of entries) paths.push(`${directory}/${name}`);
  return paths.sort();
}

test("the curated SVG inventory has exact pinned bytes and no active or external content", async () => {
  const paths = await svgInventory();
  assert.deepEqual(paths, [...expected.keys()].sort());
  let totalBytes = 0;
  await Promise.all(
    paths.map(async (path) => {
      const expectedFile = expected.get(path);
      assert(expectedFile);
      const absolute = join(root, path);
      const stat = await lstat(absolute);
      assert.equal(stat.isFile(), true, `${path} must be a regular file`);
      assert.equal(stat.isSymbolicLink(), false, `${path} must not be a symlink`);
      assert.equal(stat.size, expectedFile.bytes, `${path} byte size`);
      assert(stat.size <= 8 * 1024, `${path} exceeds the per-file cap`);
      const bytes = await readFile(absolute);
      assert.equal(sha256(bytes), expectedFile.sha256, `${path} digest`);
      const source = bytes.toString("utf8");
      assert.match(source, /<svg\b/i, `${path} SVG root`);
      assert.match(source, /\bviewBox=["'][^"']+["']/i, `${path} viewBox`);
      assert.doesNotMatch(
        source,
        /<(?:script|foreignObject|iframe|object|embed|image|audio|video)\b/i,
        `${path} active or embedded content`,
      );
      assert.doesNotMatch(source, /\son[a-z]+\s*=/i, `${path} event attribute`);
      assert.doesNotMatch(
        source,
        /(?:href|xlink:href)\s*=\s*["'](?!#)/i,
        `${path} external reference`,
      );
      assert.doesNotMatch(source, /url\(\s*["']?(?!#)/i, `${path} external CSS reference`);
      totalBytes += stat.size;
    }),
  );
  assert.equal(totalBytes, 32_045);
  assert(totalBytes <= 64 * 1024);
});

test("provenance is complete and pins source records and unchanged license texts", async () => {
  const provenance = JSON.parse(await readFile(join(root, "PROVENANCE.json"), "utf8"));
  assert.equal(provenance.schemaVersion, "safu.logo-provenance.v1");
  assert.equal(provenance.assets.length, 27);
  assert.deepEqual(
    provenance.assets.map(({ localPath, bytes, sha256: digest }) => ({
      localPath,
      bytes,
      sha256: digest,
    })),
    [...expected].map(([localPath, record]) => ({ localPath, ...record })),
  );
  assert.deepEqual(provenance.totals, { svgFiles: 27, svgBytes: 32_045 });
  assert.deepEqual(provenance.tokenIdentities, [
    {
      chainId: 1,
      contract: "0x93A2Db22B7c736B341C32Ff666307F4a9ED910F5",
      asset: "tokens/hyper-ethereum.svg",
      evidence: {
        upstreamRepository: "https://github.com/hyperlane-xyz/hyperlane-registry",
        upstreamCommit: "cd1b8032e8cb5b1725af802bed00ba500662f189",
        upstreamPath:
          "deployments/warp_routes/HYPER/arbitrum-base-bsc-ethereum-optimism-config.yaml",
        bytes: 2777,
        sha256: "3c2ec88adcdbbecdf6c39dd11608c21121817ea1925166445ebfb349eabe57fc",
      },
    },
    {
      chainId: 1,
      contract: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
      asset: "tokens/dai.svg",
      evidence: {
        upstreamRepository: "https://github.com/sky-ecosystem/developerguides",
        upstreamCommit: "a68cb9d61a49611c0b41404188da6e50f4869ab7",
        upstreamPath: "dai/dai-token/dai-token.md",
        bytes: 14305,
        sha256: "7329b7acc5c7c86683faeed919bfd764cdae280b98e87f1e43ed6a7ec3cb31c8",
      },
    },
    {
      chainId: 1,
      contract: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      asset: "tokens/eth.svg",
      evidence: {
        upstreamRepository: "https://github.com/gnosis/canonical-weth",
        upstreamCommit: "3c3b0292fb007d41d5d718bb3195f824a0222b80",
        upstreamPath: "README.md",
        bytes: 913,
        sha256: "a6098c424362ab206ce66836e3d0b97126b123a89885574e503d19840c717100",
      },
    },
    {
      chainId: 8453,
      contract: "0x4200000000000000000000000000000000000006",
      asset: "tokens/eth.svg",
      evidence: {
        upstreamRepository: "https://github.com/base/skills",
        upstreamCommit: "69d21a04370e88d43f0393971aeae0d3acb1b6cd",
        upstreamPath: "skills/base-mcp/plugins/uniswap.md",
        bytes: 15650,
        sha256: "5763ef414944a94d8764746da6526c77f220216ab11cf3a9a311e3c8e70d2eb6",
      },
    },
  ]);
  const licensePins = new Map([
    ["web3icons-MIT.txt", "fcbc59252ec73f93cb16242e7a10157747058b70d561a2cec650d8dc60778263"],
    [
      "hyperlane-registry-MIT.txt",
      "b43105984ce95ff8ffc5556fd47360f6554d22b76957ec7a6bef0b91d71c4e59",
    ],
  ]);
  await Promise.all(
    [...licensePins].map(async ([name, digest]) => {
      const stat = await lstat(join(root, name));
      assert.equal(stat.isFile(), true);
      assert.equal(stat.isSymbolicLink(), false);
      assert.equal(sha256(await readFile(join(root, name))), digest);
    }),
  );
  for (const asset of provenance.assets) {
    assert.equal(relative(root, join(root, asset.localPath)), asset.localPath);
  }
});
