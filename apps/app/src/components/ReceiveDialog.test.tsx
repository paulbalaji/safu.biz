import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { getAddress } from "viem";
import { ReceiveDialog } from "./ReceiveDialog.js";

const safe = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
function markup(chainId = 1, address = safe, networkName = "Ethereum") {
  const onCopy = vi.fn(async () => true);
  const onClose = vi.fn();
  const html = renderToStaticMarkup(
    <ReceiveDialog
      name="Treasury"
      safe={address}
      chainId={chainId}
      networkName={networkName}
      onCopy={onCopy}
      onClose={onClose}
    />,
  );
  expect(onCopy).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  return html;
}
function matrix(html: string) {
  const qr = /<svg[^>]*data-testid="receive-qr"[\s\S]*?<\/svg>/.exec(html)?.[0];
  if (!qr) throw new Error("Missing local QR image");
  const paths = Array.from(qr.matchAll(/ d="([^"]+)"/g), (match) => match[1]);
  expect(paths.length).toBeGreaterThan(0);
  return paths;
}

describe("receive dialog", () => {
  it("shows the complete checksummed destination and explicit network without claiming copy success", () => {
    const html = markup();
    expect(html).toContain(`data-testid="receive-address">${safe}</code>`);
    expect(html).toContain("Ethereum · Chain 1");
    expect(html).toContain("Choose Ethereum in the sending wallet");
    expect(html).toContain('data-testid="copy-receive-address"');
    expect(html).not.toContain('data-testid="receive-copy-success"');
    expect(html).not.toContain('data-testid="receive-copy-error"');
    expect(html.match(/autofocus=""/g)).toHaveLength(1);
    expect(html).toContain("aria-labelledby=");
    expect(html).toContain("aria-describedby=");
  });

  it("changes the actual QR matrix for either network or destination, independently of labels", () => {
    const original = matrix(markup());
    expect(matrix(markup(1, safe, "Renamed network"))).toEqual(original);
    expect(matrix(markup(8453, safe, "Ethereum"))).not.toEqual(original);
    expect(matrix(markup(1, getAddress("0x2222222222222222222222222222222222222222")))).not.toEqual(
      original,
    );
  });

  it("renders an on-device SVG and escaped account labels without starting requests", () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const html = renderToStaticMarkup(
        <ReceiveDialog
          name="<img src=x onerror=alert(1)>"
          safe={safe}
          chainId={1}
          networkName="<script>network</script>"
          onCopy={async () => true}
          onClose={() => {}}
        />,
      );
      expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
      expect(html).toContain("&lt;script&gt;network&lt;/script&gt;");
      expect(html).not.toContain("<img");
      expect(html).not.toContain("<script");
      expect(html).not.toMatch(/(?:src|href)="https?:/);
      expect(html).toContain('height="176"');
      expect(html).toContain('width="176"');
      expect(matrix(html).length).toBeGreaterThan(0);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });
});
