---
title: Supported scope
description: Separate the transaction foundation from the capabilities that still need proof.
slug: scope
---

## The first milestone

The initial implementation targets a shared Safe transaction core and CLI, with local native transfers and MultiSend batches. Completion requires contract-oracle hash checks, meaningful refusal tests, and actual local Safe execution.

The implementation repository’s `docs/STATE.md` is the detailed evidence record. This website does not certify unverified behavior by listing it as a roadmap item.

## Planned capabilities

| Capability                             | Current boundary                                                    |
| -------------------------------------- | ------------------------------------------------------------------- |
| Browser application                    | Planned at `app.safu.biz`; not live                                 |
| Browser passkey owners                 | Planned; physical-device and complete Safe execution proof required |
| Mobile and YubiKey signing             | Planned; device-specific acceptance required                        |
| Hosted proposal and assertion exchange | Planned; coordination design still needs a focused experiment       |
| Domain-independent recovery            | Required design goal; end-to-end proof outstanding                  |
| Index reconstruction and full export   | Planned; must be demonstrated by deleting/rebuilding the index      |
| Native Secure Enclave / PIV signing    | Later investigation; separate from WebAuthn                         |
| Mainnet use                            | No production-readiness claim                                       |

## What the website does today

This repository produces a static landing page and documentation. It does not connect wallets, collect email addresses, accept proposals, store signatures, or execute transactions. It uses no analytics, third-party fonts, or client-side JavaScript.

## Evidence before expansion

A green build, a passing unit test, a deployed website, and a successful signed transaction prove different things. Record the exact commit, contract versions, chain, device/browser/firmware where relevant, and result for each milestone.

Before public product use, require security review of authority and signature boundaries, a tested recovery route, and independently verified transaction outcomes. No audit or external security review has been completed as part of building this website.
