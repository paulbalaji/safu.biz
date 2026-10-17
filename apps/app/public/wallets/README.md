# Wallet artwork

The wallet chooser serves these curated SVGs locally. Announced reverse-DNS
names select artwork only; extensions can impersonate those names. Artwork does
not authenticate an extension or affect provider selection, permissions, signing,
or execution. Injected icon payloads are never read. Unknown and legacy wallets
use Safu's first-party generic wallet glyph.

The SVG files are unchanged copies from these pinned upstream UI collections.
All were inspected: they contain only vector geometry, local gradients and clip
paths, with no scripts, event handlers, external references, embedded images, or
foreign objects. No runtime download or additional dependency is required.

RainbowKit artwork is distributed under its retained [MIT license](rainbowkit-MIT.txt).
The Keplr artwork is distributed under Cosmos Kit's retained
[BSD 3-Clause Clear license](cosmos-kit-BSD-3-Clause-Clear.txt). Wallet names and
marks remain their respective owners' property; inclusion implies no affiliation
or endorsement. These third-party assets are not relicensed as Safu code.

| Local file     | Immutable source                                                                                                                                                                                   | SHA256                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `rabby.svg`    | [rainbow-me/rainbowkit](https://github.com/rainbow-me/rainbowkit/blob/03360ee924cfa6af13ff1d623b356bf5a170348e/packages/rainbowkit/src/wallets/walletConnectors/rabbyWallet/rabbyWallet.svg)       | `dcae4de88ebfa10cffa1fe28df13d7c8c0b40736ef2b704f1f2fc348e777e443` |
| `okx.svg`      | [rainbow-me/rainbowkit](https://github.com/rainbow-me/rainbowkit/blob/03360ee924cfa6af13ff1d623b356bf5a170348e/packages/rainbowkit/src/wallets/walletConnectors/okxWallet/okxWallet.svg)           | `d82233b20d10010ec65342951b5ae99b11baaef7e7c3ca3af516c82124589422` |
| `phantom.svg`  | [rainbow-me/rainbowkit](https://github.com/rainbow-me/rainbowkit/blob/03360ee924cfa6af13ff1d623b356bf5a170348e/packages/rainbowkit/src/wallets/walletConnectors/phantomWallet/phantomWallet.svg)   | `f841f8112e131259a2e5123177950099c79487e61e77971f4e193e6c374419eb` |
| `metamask.svg` | [rainbow-me/rainbowkit](https://github.com/rainbow-me/rainbowkit/blob/03360ee924cfa6af13ff1d623b356bf5a170348e/packages/rainbowkit/src/wallets/walletConnectors/metaMaskWallet/metaMaskWallet.svg) | `892c7dfab8c4ca5682878dda3f42f55a75195d7d365e4adb0832845f3a0a2135` |
| `coinbase.svg` | [rainbow-me/rainbowkit](https://github.com/rainbow-me/rainbowkit/blob/03360ee924cfa6af13ff1d623b356bf5a170348e/packages/rainbowkit/src/wallets/walletConnectors/coinbaseWallet/coinbaseWallet.svg) | `74b55347075cbbb2a0292cca0f94459d531afd23586ecfd2fcc670236c590439` |
| `keplr.svg`    | [cosmology-tech/cosmos-kit](https://github.com/cosmology-tech/cosmos-kit/blob/2c19960a82904d572ccea8c110e48a3c05bca6c1/public/images/logos/wallets/keplr.svg)                                      | `b200b3146594e7b54b1c9b5e5c8182134784e29f1d54880d8e3d2440ac07d282` |

The Rabby, OKX, Phantom, MetaMask, and Coinbase reverse-DNS mappings follow
[RainbowKit's connector definitions](https://github.com/rainbow-me/rainbowkit/tree/03360ee924cfa6af13ff1d623b356bf5a170348e/packages/rainbowkit/src/wallets/walletConnectors).
Keplr uses the announced `app.keplr` identity. Mappings require exact matches;
wallet labels and reverse-DNS suffixes cannot select arbitrary image URLs.
