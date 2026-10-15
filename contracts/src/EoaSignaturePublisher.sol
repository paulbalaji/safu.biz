// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Publishes untrusted EOA signature bytes. Publication grants no Safe authority.
contract EoaSignaturePublisher {
    error InvalidSafe();
    error InvalidClaimedOwner();
    error InvalidSignatureLength();

    event EoaSignaturePublishedV1(
        address indexed safe,
        bytes32 indexed claimedSafeTxHash,
        address indexed claimedOwner,
        bytes signature
    );

    /// @dev The indexes and signature are unverified claims, independent of msg.sender.
    ///      Clients must recover the signer against the complete proposal and separately
    ///      check the actual chain, Safe, current owners, threshold and nonce before execution.
    function publishV1(
        address safe,
        bytes32 claimedSafeTxHash,
        address claimedOwner,
        bytes calldata signature
    ) external {
        if (safe == address(0)) revert InvalidSafe();
        if (claimedOwner == address(0)) revert InvalidClaimedOwner();
        if (signature.length != 65) revert InvalidSignatureLength();
        emit EoaSignaturePublishedV1(safe, claimedSafeTxHash, claimedOwner, signature);
    }
}
