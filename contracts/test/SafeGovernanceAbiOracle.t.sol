// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";

interface ISafeGovernanceCalls {
    function addOwnerWithThreshold(address owner, uint256 threshold) external;
    function removeOwner(address prevOwner, address owner, uint256 threshold) external;
    function swapOwner(address prevOwner, address oldOwner, address newOwner) external;
    function changeThreshold(uint256 threshold) external;
}

contract SafeGovernanceAbiOracleTest is Test {
    address private constant FIRST = 0x1111111111111111111111111111111111111111;
    address private constant MIDDLE = 0x3333333333333333333333333333333333333333;
    address private constant REPLACEMENT = 0x5555555555555555555555555555555555555555;
    address private constant SENTINEL = address(1);

    function testGuidedGovernanceCalldataLayouts() public pure {
        assertEq(
            abi.encodeCall(ISafeGovernanceCalls.addOwnerWithThreshold, (REPLACEMENT, 3)),
            hex"0d582f1300000000000000000000000055555555555555555555555555555555555555550000000000000000000000000000000000000000000000000000000000000003"
        );
        assertEq(
            abi.encodeCall(ISafeGovernanceCalls.removeOwner, (SENTINEL, FIRST, 2)),
            hex"f8dc5dd9000000000000000000000000000000000000000000000000000000000000000100000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000000000000000000002"
        );
        assertEq(
            abi.encodeCall(ISafeGovernanceCalls.removeOwner, (FIRST, MIDDLE, 2)),
            hex"f8dc5dd9000000000000000000000000111111111111111111111111111111111111111100000000000000000000000033333333333333333333333333333333333333330000000000000000000000000000000000000000000000000000000000000002"
        );
        assertEq(
            abi.encodeCall(ISafeGovernanceCalls.swapOwner, (FIRST, MIDDLE, REPLACEMENT)),
            hex"e318b52b000000000000000000000000111111111111111111111111111111111111111100000000000000000000000033333333333333333333333333333333333333330000000000000000000000005555555555555555555555555555555555555555"
        );
        assertEq(
            abi.encodeCall(ISafeGovernanceCalls.changeThreshold, (3)),
            hex"694e80c30000000000000000000000000000000000000000000000000000000000000003"
        );
    }

    function testThresholdUsesFullUint256Word() public pure {
        assertEq(
            abi.encodeCall(ISafeGovernanceCalls.changeThreshold, (type(uint256).max)),
            bytes.concat(ISafeGovernanceCalls.changeThreshold.selector, bytes32(type(uint256).max))
        );
    }
}
