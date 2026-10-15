#!/bin/sh
set -eu

# Keep upstream release semantics on Solidity 0.7.6; first-party tests use 0.8.30.
forge build
build_release() {
  safu_source="dependencies/$2/contracts"
  FOUNDRY_PROFILE="$1" forge build \
    "$safu_source/$3.sol" "$safu_source/$3L2.sol" \
    "$safu_source/proxies/$4.sol" "$safu_source/libraries/MultiSendCallOnly.sol"
}
build_release release130 safe-smart-account-130-1.3.0 GnosisSafe GnosisSafeProxyFactory
build_release release140 safe-smart-account-140-1.4.0 Safe SafeProxyFactory
build_release release141 safe-smart-account-141-1.4.1 Safe SafeProxyFactory
build_release release150 safe-smart-account-1.5.0 Safe SafeProxyFactory
