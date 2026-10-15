// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { Safe } from "safe-smart-account/Safe.sol";
import { OwnerManager } from "safe-smart-account/base/OwnerManager.sol";
import { Enum } from "safe-smart-account/libraries/Enum.sol";
import { MultiSendCallOnly } from "safe-smart-account/libraries/MultiSendCallOnly.sol";
import { SafeProxyFactory } from "safe-smart-account/proxies/SafeProxyFactory.sol";
import { TestToken } from "./fixtures/TestToken.sol";

abstract contract SafeExecutionTestBase is Test {
    struct Transaction {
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

    uint256 private constant OWNER_ONE = 0xA11CE;
    uint256 private constant OWNER_TWO = 0xB0B;
    uint256 private constant OWNER_THREE = 0xCA701;
    address private constant RECIPIENT = address(0xBEEF);

    Safe private safe;
    MultiSendCallOnly private multiSend;
    TestToken private token;
    Safe private singleton;
    SafeProxyFactory private factory;

    function setUp() public {
        (address implementation, address proxyFactory, address batcher) = _deployFixtures();
        singleton = Safe(payable(implementation));
        factory = SafeProxyFactory(proxyFactory);
        multiSend = MultiSendCallOnly(batcher);
        safe = _createSafe(1);
        token = new TestToken(address(safe), 1000 ether);
        vm.deal(address(safe), 10 ether);
    }

    function testNativeTransfer() public {
        Transaction memory transaction = _nativeTransfer();
        bytes32 hash = _hash(transaction);
        vm.recordLogs();
        assertTrue(_execute(transaction, _sign(hash, OWNER_ONE, OWNER_TWO)));
        _assertOutcomeLogs(vm.getRecordedLogs(), hash, true);
        assertEq(RECIPIENT.balance, 1 ether);
        assertEq(address(safe).balance, 9 ether);
        assertEq(safe.nonce(), 1);
    }

    function testTokenTransfer() public {
        Transaction memory transaction = _nativeTransfer();
        transaction.to = address(token);
        transaction.value = 0;
        transaction.data = abi.encodeCall(TestToken.transfer, (RECIPIENT, 25 ether));
        assertTrue(_execute(transaction, _sign(_hash(transaction), OWNER_ONE, OWNER_THREE)));
        assertEq(token.balanceOf(RECIPIENT), 25 ether);
        assertEq(token.balanceOf(address(safe)), 975 ether);
        assertEq(safe.nonce(), 1);
    }

    function testMultiSendNativeAndTokenTransfer() public {
        bytes memory tokenCall = abi.encodeCall(TestToken.transfer, (RECIPIENT, 25 ether));
        bytes memory calls = bytes.concat(
            abi.encodePacked(uint8(0), RECIPIENT, uint256(1 ether), uint256(0)),
            abi.encodePacked(uint8(0), address(token), uint256(0), tokenCall.length, tokenCall)
        );
        Transaction memory transaction = _nativeTransfer();
        transaction.to = address(multiSend);
        transaction.value = 0;
        transaction.operation = uint8(Enum.Operation.DelegateCall);
        transaction.data = abi.encodeCall(MultiSendCallOnly.multiSend, (calls));
        assertTrue(_execute(transaction, _sign(_hash(transaction), OWNER_ONE, OWNER_TWO)));
        assertEq(RECIPIENT.balance, 1 ether);
        assertEq(token.balanceOf(RECIPIENT), 25 ether);
        assertEq(token.balanceOf(address(safe)), 975 ether);
        assertEq(safe.nonce(), 1);
    }

    function testMultiSendFailureRevertsEveryEffect() public {
        bytes memory badTokenCall = abi.encodeCall(TestToken.transfer, (RECIPIENT, 1001 ether));
        bytes memory calls = bytes.concat(
            abi.encodePacked(uint8(0), RECIPIENT, uint256(1 ether), uint256(0)),
            abi.encodePacked(
                uint8(0), address(token), uint256(0), badTokenCall.length, badTokenCall
            )
        );
        Transaction memory transaction = _nativeTransfer();
        transaction.to = address(multiSend);
        transaction.value = 0;
        transaction.operation = uint8(Enum.Operation.DelegateCall);
        transaction.data = abi.encodeCall(MultiSendCallOnly.multiSend, (calls));
        bytes memory signatures = _sign(_hash(transaction), OWNER_ONE, OWNER_TWO);
        if (keccak256(bytes(_version())) == keccak256("1.5.0")) {
            vm.expectRevert(bytes("insufficient balance"));
        } else {
            vm.expectRevert(bytes("GS013"));
        }
        _execute(transaction, signatures);
        assertEq(RECIPIENT.balance, 0);
        assertEq(token.balanceOf(RECIPIENT), 0);
        assertEq(safe.nonce(), 0);
    }

    function testInsufficientSignaturesRefused() public {
        Transaction memory transaction = _nativeTransfer();
        bytes memory signature = _signature(_hash(transaction), OWNER_ONE);
        vm.expectRevert(bytes("GS020"));
        _execute(transaction, signature);
        _assertNoExecution();
    }

    function testNonOwnerSignatureRefused() public {
        Transaction memory transaction = _nativeTransfer();
        bytes memory signatures = _sign(_hash(transaction), OWNER_ONE, 0xBAD);
        vm.expectRevert(bytes("GS026"));
        _execute(transaction, signatures);
        _assertNoExecution();
    }

    function testDuplicateOwnerSignatureRefused() public {
        Transaction memory transaction = _nativeTransfer();
        bytes memory signature = _signature(_hash(transaction), OWNER_ONE);
        vm.expectRevert(bytes("GS026"));
        _execute(transaction, bytes.concat(signature, signature));
        _assertNoExecution();
    }

    function testCurrentThresholdEnforced() public {
        Transaction memory change = _nativeTransfer();
        change.to = address(safe);
        change.value = 0;
        change.data = abi.encodeCall(OwnerManager.changeThreshold, (3));
        assertTrue(_execute(change, _sign(_hash(change), OWNER_ONE, OWNER_TWO)));
        assertEq(safe.getThreshold(), 3);

        Transaction memory transaction = _nativeTransfer();
        transaction.nonce = 1;
        bytes memory signatures = _sign(_hash(transaction), OWNER_ONE, OWNER_TWO);
        vm.expectRevert(bytes("GS020"));
        _execute(transaction, signatures);
        assertEq(RECIPIENT.balance, 0);
        assertEq(safe.nonce(), 1);
    }

    function testInnerFailureCanConsumeNonceWithoutDestinationEffect() public {
        Transaction memory transaction = _nativeTransfer();
        transaction.to = address(token);
        transaction.value = 0;
        transaction.safeTxGas = 100000;
        transaction.data = abi.encodeCall(TestToken.transfer, (RECIPIENT, 1001 ether));
        bytes32 hash = _hash(transaction);
        vm.recordLogs();
        assertFalse(_execute(transaction, _sign(hash, OWNER_ONE, OWNER_TWO)));
        _assertOutcomeLogs(vm.getRecordedLogs(), hash, false);
        assertEq(token.balanceOf(RECIPIENT), 0);
        assertEq(safe.nonce(), 1);
    }

    function testWrongNonceRefused() public {
        Transaction memory transaction = _nativeTransfer();
        transaction.nonce = 1;
        bytes memory signatures = _sign(_hash(transaction), OWNER_ONE, OWNER_TWO);
        vm.expectRevert(bytes("GS026"));
        _execute(transaction, signatures);
        _assertNoExecution();
    }

    function testReusedNonceRefused() public {
        Transaction memory transaction = _nativeTransfer();
        bytes memory signatures = _sign(_hash(transaction), OWNER_ONE, OWNER_TWO);
        assertTrue(_execute(transaction, signatures));
        vm.expectRevert(bytes("GS026"));
        _execute(transaction, signatures);
        assertEq(RECIPIENT.balance, 1 ether);
        assertEq(safe.nonce(), 1);
    }

    function testWrongChainRefused() public {
        Transaction memory transaction = _nativeTransfer();
        bytes memory signatures = _sign(_hash(transaction), OWNER_ONE, OWNER_TWO);
        vm.chainId(block.chainid + 1);
        vm.expectRevert(bytes("GS026"));
        _execute(transaction, signatures);
        _assertNoExecution();
    }

    function testWrongSafeRefused() public {
        Transaction memory transaction = _nativeTransfer();
        bytes memory signatures = _sign(_hash(transaction), OWNER_ONE, OWNER_TWO);
        safe = _createSafe(2);
        vm.deal(address(safe), 10 ether);
        vm.expectRevert(bytes("GS026"));
        _execute(transaction, signatures);
        _assertNoExecution();
    }

    /// @dev The oracle uses high-level EIP-712 encoding, independent of Safe's assembly encoder.
    function testFuzzHashMatchesEip712Oracle(Transaction memory transaction) public view {
        transaction.operation %= 2;
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(uint256 chainId,address verifyingContract)"),
                block.chainid,
                address(safe)
            )
        );
        bytes32 transactionType = keccak256(
            "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)"
        );
        bytes32 structure = keccak256(
            abi.encode(
                transactionType,
                transaction.to,
                transaction.value,
                keccak256(transaction.data),
                transaction.operation,
                transaction.safeTxGas,
                transaction.baseGas,
                transaction.gasPrice,
                transaction.gasToken,
                transaction.refundReceiver,
                transaction.nonce
            )
        );
        assertEq(_hash(transaction), keccak256(abi.encodePacked(hex"1901", domain, structure)));
    }

    /// @dev Every signed field is changed independently; no assume filters discard generated inputs.
    function testFuzzAlteredFieldRefused(uint8 field) public {
        Transaction memory transaction = _nativeTransfer();
        bytes32 originalHash = _hash(transaction);
        bytes memory signatures = _sign(originalHash, OWNER_ONE, OWNER_TWO);
        uint256 selected = bound(field, 0, 9);
        if (selected == 0) transaction.to = address(0xCAFE);
        else if (selected == 1) transaction.value += 1;
        else if (selected == 2) transaction.data = hex"ff";
        else if (selected == 3) transaction.operation = uint8(Enum.Operation.DelegateCall);
        else if (selected == 4) transaction.safeTxGas = 100000;
        else if (selected == 5) transaction.baseGas = 1;
        else if (selected == 6) transaction.gasPrice = 1;
        else if (selected == 7) transaction.gasToken = address(token);
        else if (selected == 8) transaction.refundReceiver = address(0xCAFE);
        else transaction.nonce = 1;
        assertNotEq(_hash(transaction), originalHash);
        // The nonce is an implicit input to execTransaction: sign the wrong nonce instead.
        if (selected == 9) signatures = _sign(_hash(transaction), OWNER_ONE, OWNER_TWO);
        vm.expectRevert(bytes("GS026"));
        _execute(transaction, signatures);
        _assertNoExecution();
    }

    function testVersionAndInitialQuorum() public view {
        assertEq(safe.VERSION(), _version());
        assertEq(safe.getThreshold(), 2);
        assertEq(safe.getOwners().length, 3);
    }

    function _version() internal pure virtual returns (string memory) {
        return "1.5.0";
    }

    function _isL2() internal pure virtual returns (bool) {
        return false;
    }

    function _deployFixtures() internal virtual returns (address, address, address) {
        return
            (address(new Safe()), address(new SafeProxyFactory()), address(new MultiSendCallOnly()));
    }

    function _assertOutcomeLogs(Vm.Log[] memory logs, bytes32 hash, bool succeeded) private view {
        bytes32 successTopic = keccak256("ExecutionSuccess(bytes32,uint256)");
        bytes32 failureTopic = keccak256("ExecutionFailure(bytes32,uint256)");
        bytes32 l2Topic = keccak256(
            "SafeMultiSigTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes,bytes)"
        );
        bool sawL2;
        uint256 outcomes;
        for (uint256 index; index < logs.length; index++) {
            Vm.Log memory entry = logs[index];
            if (entry.emitter != address(safe) || entry.topics.length == 0) continue;
            if (entry.topics[0] == l2Topic) sawL2 = true;
            if (entry.topics[0] != successTopic && entry.topics[0] != failureTopic) continue;
            outcomes++;
            assertEq(entry.topics[0], succeeded ? successTopic : failureTopic);
            if (keccak256(bytes(_version())) == keccak256("1.3.0")) {
                assertEq(entry.topics.length, 1);
                assertEq(entry.data.length, 64);
                (bytes32 eventHash, uint256 payment) = abi.decode(entry.data, (bytes32, uint256));
                assertEq(eventHash, hash);
                assertEq(payment, 0);
            } else {
                assertEq(entry.topics.length, 2);
                assertEq(entry.topics[1], hash);
                assertEq(entry.data.length, 32);
                assertEq(abi.decode(entry.data, (uint256)), 0);
            }
        }
        assertEq(outcomes, 1);
        assertEq(sawL2, _isL2());
    }

    function _nativeTransfer() private pure returns (Transaction memory transaction) {
        transaction.to = RECIPIENT;
        transaction.value = 1 ether;
    }

    function _createSafe(uint256 salt) private returns (Safe) {
        address[] memory owners = new address[](3);
        owners[0] = vm.addr(OWNER_ONE);
        owners[1] = vm.addr(OWNER_TWO);
        owners[2] = vm.addr(OWNER_THREE);
        bytes memory initializer = abi.encodeCall(
            Safe.setup,
            (owners, 2, address(0), bytes(""), address(0), address(0), 0, payable(address(0)))
        );
        return Safe(
            payable(address(factory.createProxyWithNonce(address(singleton), initializer, salt)))
        );
    }

    function _hash(Transaction memory transaction) private view returns (bytes32) {
        return safe.getTransactionHash(
            transaction.to,
            transaction.value,
            transaction.data,
            Enum.Operation(transaction.operation),
            transaction.safeTxGas,
            transaction.baseGas,
            transaction.gasPrice,
            transaction.gasToken,
            transaction.refundReceiver,
            transaction.nonce
        );
    }

    function _execute(Transaction memory transaction, bytes memory signatures)
        private
        returns (bool)
    {
        return safe.execTransaction(
            transaction.to,
            transaction.value,
            transaction.data,
            Enum.Operation(transaction.operation),
            transaction.safeTxGas,
            transaction.baseGas,
            transaction.gasPrice,
            transaction.gasToken,
            payable(transaction.refundReceiver),
            signatures
        );
    }

    function _signature(bytes32 hash, uint256 key) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, hash);
        return abi.encodePacked(r, s, v);
    }

    function _sign(bytes32 hash, uint256 firstKey, uint256 secondKey)
        private
        pure
        returns (bytes memory)
    {
        return vm.addr(firstKey) < vm.addr(secondKey)
            ? bytes.concat(_signature(hash, firstKey), _signature(hash, secondKey))
            : bytes.concat(_signature(hash, secondKey), _signature(hash, firstKey));
    }

    function _assertNoExecution() private view {
        assertEq(RECIPIENT.balance, 0);
        assertEq(safe.nonce(), 0);
    }
}

contract SafeExecutionTest is SafeExecutionTestBase { }
