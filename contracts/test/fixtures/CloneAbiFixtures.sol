// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Original synthetic ERC-1167 forwarding oracle. Never deploy publicly.
contract CloneAbiLogic {
    uint256 public stored;

    error CloneFailure(uint256 code);

    function setAndReturn(uint256 value) external returns (uint256) {
        stored = value;
        return value + 1;
    }

    function echo(bytes calldata value) external pure returns (bytes memory) {
        return value;
    }

    function fail(uint256 code) external pure {
        revert CloneFailure(code);
    }
}
