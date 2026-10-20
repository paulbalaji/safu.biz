import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChainLogo, NativeAssetLogo, TokenLogo } from "./AssetLogo.js";

describe("curated chain and asset artwork", () => {
  it("renders fixed decorative local artwork for exact identities", () => {
    const chain = renderToStaticMarkup(<ChainLogo chainId={8453} />);
    expect(chain).toContain('src="/logos/chains/base.svg"');
    expect(chain).toContain('width="20"');
    expect(chain).toContain('height="20"');
    expect(chain).toContain('alt=""');
    expect(chain).toContain('aria-hidden="true"');

    const native = renderToStaticMarkup(<NativeAssetLogo chainId={8453} />);
    expect(native).toContain('src="/logos/chains/ethereum.svg"');
    expect(native).not.toContain('src="/logos/chains/base.svg"');

    const hyperAddress = "0x93A2Db22B7c736B341C32Ff666307F4a9ED910F5";
    const token = renderToStaticMarkup(<TokenLogo chainId={1} token={hyperAddress} />);
    expect(token).toContain('src="/logos/tokens/hyper-ethereum.svg"');
  });

  it("keeps a fixed empty slot for unknown identities without reflecting input", () => {
    const chain = renderToStaticMarkup(<ChainLogo chainId={31337} className="consumer-logo" />);
    expect(chain).toContain('class="asset-logo consumer-logo"');
    expect(chain).not.toContain("<img");

    const token = renderToStaticMarkup(
      <TokenLogo chainId={1} token="https://attacker.example/logo.svg" />,
    );
    expect(token).toContain('class="asset-logo"');
    expect(token).not.toContain("<img");
    expect(token).not.toContain("attacker");
  });
});
