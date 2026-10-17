// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Ordered-call/rollback fixture for owned local tests only.
contract MixedBatchTarget {
    uint256 public value;

    function step(uint256 expected, uint256 next) external {
        require(value == expected, "unexpected prior value");
        value = next;
    }
}
