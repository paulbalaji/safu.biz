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
    { bytes: 883, sha256: "13000a07295e1d616209f689cc9d383e0f60e1ded9afd608009dd10bcac1e016" },
  ],
  [
    "chains/base.svg",
    { bytes: 477, sha256: "df9d2b92eaeac87902d879febddc5493cb1171ef38bfa37422ae339df5824bd8" },
  ],
  [
    "chains/arbitrum-one.svg",
    { bytes: 1408, sha256: "8480f7abfc5cbecf40d7239543c6659e884fb598fd34a689c613dd08347465d7" },
  ],
  [
    "chains/optimism.svg",
    { bytes: 996, sha256: "2caa364e58a8a7b316b190a2252bb9070f9897c7fa5adfdfa557d84d7d0a4e3b" },
  ],
  [
    "chains/polygon.svg",
    { bytes: 951, sha256: "fc3a795234b7985b5b8aaea882283f99f23c7bba2a2dbd5526c273243962304f" },
  ],
  [
    "chains/binance-smart-chain.svg",
    { bytes: 738, sha256: "d4234666d23d88a2bf98acc83f9f83a3dfa7e9cf15e053f470282795f6eebbda" },
  ],
  [
    "chains/avalanche.svg",
    { bytes: 815, sha256: "9d08572e1d7aea76786e384db20e773ba9000a38deaeabf230c676da1964152f" },
  ],
  [
    "chains/gnosis.svg",
    { bytes: 1061, sha256: "411712add25d8e4aa8c5ccf0c087097584cfebf36a4d2eae0666329d3e0f2ecc" },
  ],
  [
    "chains/hyper-evm.svg",
    { bytes: 481, sha256: "50c37267b12198e358470179f88d1e1210619745252bf8d84bf1451775869252" },
  ],
  [
    "chains/robinhood.svg",
    { bytes: 802, sha256: "e0b43878cae335e887e066304807b6754a9eb3e0b18dffcb801443c6716e5cbe" },
  ],
  [
    "chains/monad.svg",
    { bytes: 356, sha256: "b37d2eb6583f5edec115418f834caeb93277935b818c0a2440efd5d444f4b369" },
  ],
  [
    "chains/unichain.svg",
    { bytes: 249, sha256: "4c0bf6ba029b90fe0b474f04719e1667f823557e5085fc497681aaab0f75ac96" },
  ],
  [
    "chains/linea.svg",
    { bytes: 318, sha256: "c9a3f78ebc44fc7142c7c13e5fd64ca363b445d238e5f47b0e616ee8d3aec6df" },
  ],
  [
    "chains/scroll.svg",
    { bytes: 1812, sha256: "54aebac967b6dbac3e4d03f3a68de11105a9282161b469695b832ea606f39ca3" },
  ],
  [
    "chains/zksync.svg",
    { bytes: 289, sha256: "4581ad60caef604a8be67de8757cd408d99d33da1a1591ff5cd5aefda8e95e07" },
  ],
  [
    "chains/mantle.svg",
    { bytes: 2133, sha256: "dcc95331ca9f4e4a5dbdc95e11fb7d441532288105ad774e65e5080a6d351189" },
  ],
  [
    "chains/sonic.svg",
    { bytes: 942, sha256: "784bd4376e39b87ab51ea133204205d960e9fb5949cfa53b4806e7da3787ecb8" },
  ],
  [
    "chains/berachain.svg",
    { bytes: 2956, sha256: "8d9c8e8a3ad162312bac7a3a1b1e08612f2c78cf27d8b940e8fe782b6406de73" },
  ],
  [
    "chains/ink.svg",
    { bytes: 792, sha256: "0f462e6cfc156637b8171261c9bcdee89b6661a71a1bb7218782ee3eec107f5a" },
  ],
  [
    "chains/world.svg",
    { bytes: 1111, sha256: "322a38acdc777b0d5f492da79920207d9935d43ba179bab8b50891571b95a046" },
  ],
  [
    "chains/soneium.svg",
    { bytes: 587, sha256: "fea728961a8eef3f0b78bf942162c507de9088892c6a4478f7228a97d80dbafc" },
  ],
  [
    "chains/plasma.svg",
    { bytes: 2970, sha256: "f659171840379fc3e81dd87cd572bdf7823a235c9bc65a5414610dc103f0c5f7" },
  ],
  [
    "chains/katana.svg",
    { bytes: 277, sha256: "e854c4b2f689ed7227a2608f5db404c5fb061adecbe637022d93f8f0c39cff9f" },
  ],
  [
    "chains/blast.svg",
    { bytes: 403, sha256: "51b1f997cce3b53ace04746d416dd845aaa6c0b9f504527b7f4930be9e584a96" },
  ],
  [
    "tokens/hyper-ethereum.svg",
    { bytes: 1756, sha256: "7536e3358354904c920bcd03c3faede4ec806c7df7a278dc81b68aadffb8b570" },
  ],
  [
    "tokens/dai.svg",
    { bytes: 515, sha256: "9ef9e22d8e27fbf47839cf572896f9fae0ee51dfcdfd13d069752995b308ca69" },
  ],
  [
    "tokens/eth.svg",
    { bytes: 880, sha256: "0f717634cda210dc965a7bca57e593880612d8f48ab88daef69dc8416937162a" },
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
  assert.equal(totalBytes, 26_958);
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
  assert.deepEqual(provenance.totals, { svgFiles: 27, svgBytes: 26_958 });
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
