// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { ProposalPublisher } from "../src/ProposalPublisher.sol";

contract PublicationWrapper {
    function publish(
        ProposalPublisher publisher,
        address safe,
        bytes32 claimedHash,
        ProposalPublisher.SafeTx calldata transaction
    ) external {
        publisher.publishV1(safe, claimedHash, transaction);
    }
}

contract ProposalPublisherTest is Test {
    ProposalPublisher private publisher;
    address private constant SAFE = address(0x1234);
    bytes32 private constant CLAIM = keccak256("unverified claimed Safe hash");

    function setUp() public {
        publisher = new ProposalPublisher();
    }

    function transaction(bytes memory data) private pure returns (ProposalPublisher.SafeTx memory) {
        return ProposalPublisher.SafeTx({
            to: address(0x5678),
            value: 17,
            data: data,
            operation: 1,
            safeTxGas: 19,
            baseGas: 23,
            gasPrice: 29,
            gasToken: address(0x7777),
            refundReceiver: address(0x8888),
            nonce: 9000
        });
    }

    function expectedEnvelope(ProposalPublisher.SafeTx memory txData)
        private
        view
        returns (bytes memory)
    {
        // Independent construction from ABI words, including the dynamic offset/tail.
        bytes memory prefix = bytes.concat(
            bytes32(uint256(1)),
            bytes32(block.chainid),
            bytes32(uint256(uint160(SAFE))),
            CLAIM,
            bytes32(uint256(uint160(txData.to))),
            bytes32(txData.value),
            bytes32(uint256(448))
        );
        bytes memory suffix = bytes.concat(
            bytes32(uint256(txData.operation)),
            bytes32(txData.safeTxGas),
            bytes32(txData.baseGas),
            bytes32(txData.gasPrice),
            bytes32(uint256(uint160(txData.gasToken))),
            bytes32(uint256(uint160(txData.refundReceiver))),
            bytes32(txData.nonce)
        );
        bytes memory padded = new bytes((txData.data.length + 31) / 32 * 32);
        for (uint256 i = 0; i < txData.data.length; ++i) {
            padded[i] = txData.data[i];
        }
        return bytes.concat(prefix, suffix, bytes32(txData.data.length), padded);
    }

    function assertPublication(Vm.Log memory log, bytes memory expected) private view {
        assertEq(log.emitter, address(publisher));
        assertEq(log.topics.length, 4);
        assertEq(log.topics[0], keccak256("ProposalPublished(address,bytes32,bytes32,bytes)"));
        assertEq(log.topics[1], bytes32(uint256(uint160(SAFE))));
        assertEq(log.topics[2], CLAIM);
        assertEq(log.topics[3], keccak256(expected));
        bytes memory actual = abi.decode(log.data, (bytes));
        assertEq(actual, expected);
        assertEq(log.data, abi.encode(expected));
    }

    function testNonownerWrapperDuplicatesFutureAndFalseHashRemainUntrusted() public {
        PublicationWrapper wrapper = new PublicationWrapper();
        ProposalPublisher.SafeTx memory txData = transaction(hex"abcdef");
        vm.recordLogs();
        vm.prank(address(0xbeef));
        publisher.publishV1(SAFE, CLAIM, txData);
        wrapper.publish(publisher, SAFE, CLAIM, txData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2);
        assertPublication(logs[0], expectedEnvelope(txData));
        assertPublication(logs[1], expectedEnvelope(txData));
        assertEq(address(publisher).balance, 0);
    }

    function testBoundsAndNonpayable() public {
        ProposalPublisher.SafeTx memory txData = transaction("");
        vm.expectRevert(ProposalPublisher.InvalidSafe.selector);
        publisher.publishV1(address(0), CLAIM, txData);
        txData.operation = 2;
        vm.expectRevert(ProposalPublisher.InvalidOperation.selector);
        publisher.publishV1(SAFE, CLAIM, txData);
        txData.operation = 0;
        txData.data = new bytes(128 * 1024 + 1);
        vm.expectRevert(ProposalPublisher.DataTooLarge.selector);
        publisher.publishV1(SAFE, CLAIM, txData);
        txData.data = "";
        vm.deal(address(this), 1);
        (bool success,) = address(publisher).call{ value: 1 }(
            abi.encodeCall(publisher.publishV1, (SAFE, CLAIM, txData))
        );
        assertFalse(success);
        assertEq(address(publisher).balance, 0);
    }

    function testMaximumDataAndChainBinding() public {
        ProposalPublisher.SafeTx memory txData = transaction(new bytes(128 * 1024));
        vm.chainId(777);
        vm.recordLogs();
        publisher.publishV1(SAFE, CLAIM, txData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes memory envelope = abi.decode(logs[0].data, (bytes));
        assertEq(envelope.length, 131552);
        uint256 chainId;
        assembly { chainId := mload(add(envelope, 64)) }
        assertEq(chainId, 777);
        assertEq(logs[0].topics[3], keccak256(envelope));
    }

    function testFuzzCompleteEnvelopeMatchesIndependentWords(
        bytes memory data,
        uint256 nonce,
        uint256 value
    ) public {
        // Bounded construction keeps this a payload/word oracle rather than a gas stress test.
        vm.assume(data.length <= 4096);
        ProposalPublisher.SafeTx memory txData = transaction(data);
        txData.nonce = nonce;
        txData.value = value;
        vm.recordLogs();
        publisher.publishV1(SAFE, CLAIM, txData);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertPublication(logs[0], expectedEnvelope(txData));
    }
}
