// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Reverting recipient for owned local native batch fixtures. Never deploy publicly.
contract NativeBatchRecipient {
    error PaymentRefused();

    receive() external payable {
        revert PaymentRefused();
    }
}
