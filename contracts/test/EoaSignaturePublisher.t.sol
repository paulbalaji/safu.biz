// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { Safe } from "safe-smart-account/Safe.sol";
import { SafeProxy } from "safe-smart-account/proxies/SafeProxy.sol";
import { EoaSignaturePublisher } from "../src/EoaSignaturePublisher.sol";

/// @dev Test-only relay: no production batching or execution API is introduced.
contract EoaSignatureTestWrapper {
    function publishTwo(
        EoaSignaturePublisher publisher,
        address safe,
        bytes32 hash,
        address firstOwner,
        bytes calldata firstSignature,
        address secondOwner,
        bytes calldata secondSignature
    ) external {
        publisher.publishV1(safe, hash, firstOwner, firstSignature);
        publisher.publishV1(safe, hash, secondOwner, secondSignature);
    }
}

contract EoaSignaturePublisherTest is Test {
    EoaSignaturePublisher private publisher;
    address private constant SAFE = address(0x1234);
    address private constant CLAIMED_OWNER = address(0xA11CE);
    address private constant RELAYER = address(0xBEEF);
    bytes32 private constant CLAIM = keccak256("unverified claimed Safe hash");

    function setUp() public {
        publisher = new EoaSignaturePublisher();
    }

    function assertPublication(
        Vm.Log memory log,
        address safe,
        bytes32 hash,
        address owner,
        bytes memory signature
    ) private view {
        assertEq(log.emitter, address(publisher));
        assertEq(log.topics.length, 4);
        assertEq(log.topics[0], keccak256("EoaSignaturePublishedV1(address,bytes32,address,bytes)"));
        assertEq(log.topics[1], bytes32(uint256(uint160(safe))));
        assertEq(log.topics[2], hash);
        assertEq(log.topics[3], bytes32(uint256(uint160(owner))));
        // Independent dynamic-bytes ABI words: offset32, length65, bytes, zero padding31.
        bytes memory expected =
            bytes.concat(bytes32(uint256(32)), bytes32(uint256(65)), signature, new bytes(31));
        assertEq(log.data.length, 160);
        assertEq(log.data, expected);
        assertEq(abi.decode(log.data, (bytes)), signature);
    }

    function testNonownerCanPublishExactBytesAndRepeatWithoutEndorsement() public {
        bytes memory signature =
            abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), uint8(27));
        assertTrue(RELAYER != CLAIMED_OWNER);
        vm.recordLogs();
        vm.startPrank(RELAYER);
        publisher.publishV1(SAFE, CLAIM, CLAIMED_OWNER, signature);
        publisher.publishV1(SAFE, CLAIM, CLAIMED_OWNER, signature);
        vm.stopPrank();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2);
        assertPublication(logs[0], SAFE, CLAIM, CLAIMED_OWNER, signature);
        assertPublication(logs[1], SAFE, CLAIM, CLAIMED_OWNER, signature);
        assertEq(SAFE.code.length, 0, "A publication does not require deployed Safe code");
        assertEq(address(publisher).balance, 0);
    }

    function testFalseHashOwnerAndNoncanonicalSignatureClaimsAreAccepted() public {
        bytes memory zeroSignature = new bytes(65);
        bytes memory noncanonicalSignature =
            abi.encodePacked(bytes32(type(uint256).max), bytes32(type(uint256).max), uint8(255));
        vm.recordLogs();
        publisher.publishV1(SAFE, bytes32(0), address(0xBAD), zeroSignature);
        publisher.publishV1(SAFE, bytes32(type(uint256).max), RELAYER, noncanonicalSignature);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2);
        assertPublication(logs[0], SAFE, bytes32(0), address(0xBAD), zeroSignature);
        assertPublication(logs[1], SAFE, bytes32(type(uint256).max), RELAYER, noncanonicalSignature);
    }

    function testZeroAddressesRefused() public {
        bytes memory signature = new bytes(65);
        vm.expectRevert(EoaSignaturePublisher.InvalidSafe.selector);
        publisher.publishV1(address(0), CLAIM, CLAIMED_OWNER, signature);
        vm.expectRevert(EoaSignaturePublisher.InvalidClaimedOwner.selector);
        publisher.publishV1(SAFE, CLAIM, address(0), signature);
    }

    function testAdjacentLengthsRefused() public {
        vm.expectRevert(EoaSignaturePublisher.InvalidSignatureLength.selector);
        publisher.publishV1(SAFE, CLAIM, CLAIMED_OWNER, new bytes(64));
        vm.expectRevert(EoaSignaturePublisher.InvalidSignatureLength.selector);
        publisher.publishV1(SAFE, CLAIM, CLAIMED_OWNER, new bytes(66));
    }

    function testNonpayableAndNoFallbackOrReceive() public {
        vm.deal(address(this), 2);
        vm.recordLogs();
        (bool paid,) = address(publisher).call{ value: 1 }(
            abi.encodeCall(publisher.publishV1, (SAFE, CLAIM, CLAIMED_OWNER, new bytes(65)))
        );
        assertFalse(paid);
        (bool received,) = address(publisher).call{ value: 1 }("");
        assertFalse(received);
        (bool fallbackCalled,) = address(publisher).call(hex"ffffffff");
        assertFalse(fallbackCalled);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(address(publisher).balance, 0);
        assertEq(address(this).balance, 2);
    }

    function testWrapperPublishesMultipleRecordsFromThePublisher() public {
        EoaSignatureTestWrapper wrapper = new EoaSignatureTestWrapper();
        bytes memory first = new bytes(65);
        bytes memory second = abi.encodePacked(bytes32(uint256(3)), bytes32(uint256(4)), uint8(28));
        vm.recordLogs();
        vm.prank(RELAYER);
        wrapper.publishTwo(publisher, SAFE, CLAIM, CLAIMED_OWNER, first, address(0xCA701), second);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2);
        assertPublication(logs[0], SAFE, CLAIM, CLAIMED_OWNER, first);
        assertPublication(logs[1], SAFE, CLAIM, address(0xCA701), second);
    }

    function testActualSafeAndPublisherStorageRemainUntouched() public {
        Safe singleton = new Safe();
        Safe safe = Safe(payable(address(new SafeProxy(address(singleton)))));
        address[] memory owners = new address[](3);
        owners[0] = CLAIMED_OWNER;
        owners[1] = address(0xB0B);
        owners[2] = address(0xCA701);
        safe.setup(owners, 2, address(0), "", address(0), address(0), 0, payable(address(0)));
        vm.deal(address(safe), 17 ether);
        assertEq(safe.approvedHashes(CLAIMED_OWNER, CLAIM), 0);
        vm.record();
        vm.recordLogs();
        vm.prank(RELAYER);
        publisher.publishV1(address(safe), CLAIM, CLAIMED_OWNER, new bytes(65));
        (bytes32[] memory safeReads, bytes32[] memory safeWrites) = vm.accesses(address(safe));
        (bytes32[] memory publisherReads, bytes32[] memory publisherWrites) =
            vm.accesses(address(publisher));
        assertEq(safeReads.length, 0);
        assertEq(safeWrites.length, 0);
        assertEq(publisherReads.length, 0);
        assertEq(publisherWrites.length, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertPublication(logs[0], address(safe), CLAIM, CLAIMED_OWNER, new bytes(65));
        assertEq(safe.nonce(), 0);
        assertEq(safe.getThreshold(), 2);
        assertEq(safe.getOwners(), owners);
        assertEq(safe.approvedHashes(CLAIMED_OWNER, CLAIM), 0);
        assertEq(address(safe).balance, 17 ether);
    }

    function testFuzzAll65BytesAndIndexesPreserved(
        address safe,
        address owner,
        bytes32 hash,
        bytes32 r,
        bytes32 s,
        uint8 v
    ) public {
        vm.assume(safe != address(0) && owner != address(0));
        bytes memory signature = abi.encodePacked(r, s, v);
        vm.recordLogs();
        publisher.publishV1(safe, hash, owner, signature);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertPublication(logs[0], safe, hash, owner, signature);
    }

    function testFuzzEveryOtherBoundedLengthRefused(uint16 rawLength) public {
        uint256 length = bound(uint256(rawLength), 0, 1024);
        vm.assume(length != 65);
        vm.expectRevert(EoaSignaturePublisher.InvalidSignatureLength.selector);
        publisher.publishV1(SAFE, CLAIM, CLAIMED_OWNER, new bytes(length));
    }
}
