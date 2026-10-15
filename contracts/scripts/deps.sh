#!/bin/sh
set -eu

# Install never updates an accepted dependency manifest or lock unnoticed.
# Tool upgrades and dependency changes are reviewed separately from this command.
safu_expected_foundry=$(cat .foundry-version)
case "$(forge --version | head -n 1)" in
  "forge Version: $safu_expected_foundry"|"forge Version: $safu_expected_foundry-"*) ;;
  *) echo "Expected Foundry $safu_expected_foundry. Install the pinned version first." >&2; exit 1 ;;
esac
safu_deps_snapshot=$(mktemp -d)
trap 'rm -rf "$safu_deps_snapshot"' EXIT HUP INT TERM
cp foundry.toml "$safu_deps_snapshot/foundry.toml"
cp soldeer.lock "$safu_deps_snapshot/soldeer.lock"
forge soldeer install --config-location foundry "$@"
cmp foundry.toml "$safu_deps_snapshot/foundry.toml"
cmp soldeer.lock "$safu_deps_snapshot/soldeer.lock"
