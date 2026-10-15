// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Publishes untrusted proposal bytes. Publication grants no Safe authority.
contract ProposalPublisher {
    uint256 public constant MAX_DATA_BYTES = 128 * 1024;

    struct SafeTx {
        address to;
        uint256 value;
        bytes data;
        uint8 operation;
        uint256 safeTxGas;
        uint256 baseGas;
        uint256 gasPrice;
        address gasToken;
        address refundReceiver;
        uint256 nonce;
    }

    error InvalidSafe();
    error InvalidOperation();
    error DataTooLarge();

    event ProposalPublished(
        address indexed safe,
        bytes32 indexed claimedSafeTxHash,
        bytes32 indexed envelopeHash,
        bytes envelope
    );

    /// @dev The claimed hash is unverified. Clients must recompute it and inspect the actual Safe.
    ///      This contract deliberately checks neither ownership nor the current Safe nonce.
    function publishV1(address safe, bytes32 claimedSafeTxHash, SafeTx calldata transaction)
        external
    {
        if (safe == address(0)) revert InvalidSafe();
        if (transaction.operation > 1) revert InvalidOperation();
        if (transaction.data.length > MAX_DATA_BYTES) revert DataTooLarge();
        // Split the static head to avoid legacy-codegen stack limits. This is
        // the flat fourteen-word ABI layout, not an enclosing dynamic tuple.
        bytes memory prefix = abi.encode(
            uint8(1),
            block.chainid,
            safe,
            claimedSafeTxHash,
            transaction.to,
            transaction.value,
            uint256(448)
        );
        bytes memory suffix = abi.encode(
            transaction.operation,
            transaction.safeTxGas,
            transaction.baseGas,
            transaction.gasPrice,
            transaction.gasToken,
            transaction.refundReceiver,
            transaction.nonce
        );
        bytes memory envelope = bytes.concat(
            prefix,
            suffix,
            abi.encode(transaction.data.length),
            transaction.data,
            new bytes((32 - transaction.data.length % 32) % 32)
        );
        emit ProposalPublished(safe, claimedSafeTxHash, keccak256(envelope), envelope);
    }
}
