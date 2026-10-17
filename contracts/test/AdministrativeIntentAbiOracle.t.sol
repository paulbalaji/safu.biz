// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";

/// @dev Original ABI-only compiler oracle. No implementation or behavior attestation.
interface AdministrativeIntentAbi {
    function transferOwnership(address newOwner) external;
    function renounceOwnership() external;
    function acceptOwnership() external;
    function grantRole(bytes32 role, address account) external;
    function revokeRole(bytes32 role, address account) external;
    function renounceRole(bytes32 role, address callerConfirmation) external;
}

contract AdministrativeIntentAbiOracleTest is Test {
    /// @dev No filesystem reads: Vitest separately checks the public JSON's literal ABI words.
    /// This oracle proves compiler encodings, not contract identity or successful behavior.
    function testCompilerSelectorsAndFixedVectors() public pure {
        assertEq(AdministrativeIntentAbi.transferOwnership.selector, bytes4(0xf2fde38b));
        assertEq(AdministrativeIntentAbi.renounceOwnership.selector, bytes4(0x715018a6));
        assertEq(AdministrativeIntentAbi.acceptOwnership.selector, bytes4(0x79ba5097));
        assertEq(AdministrativeIntentAbi.grantRole.selector, bytes4(0x2f2ff15d));
        assertEq(AdministrativeIntentAbi.revokeRole.selector, bytes4(0xd547741f));
        assertEq(AdministrativeIntentAbi.renounceRole.selector, bytes4(0x36568abe));
        assertEq(abi.encodeCall(AdministrativeIntentAbi.renounceOwnership, ()), hex"715018a6");
        assertEq(abi.encodeCall(AdministrativeIntentAbi.acceptOwnership, ()), hex"79ba5097");

        address account = 0x52908400098527886E0F7030069857D2E4169EE7;
        bytes32 role = 0xa5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5;
        assertStaticWords(role, account);
        assertStaticWords(bytes32(0), address(0));
        assertStaticWords(bytes32(type(uint256).max), account);
        assertStaticWords(bytes32(type(uint256).max), address(0));
    }

    /// @dev Compiler encoder versus independent fixed ABI words over arbitrary input values.
    function testFuzzCompilerStaticWords(bytes32 arbitraryRole, address arbitraryAccount)
        public
        pure
    {
        assertStaticWords(arbitraryRole, arbitraryAccount);
    }

    function assertStaticWords(bytes32 arbitraryRole, address arbitraryAccount) private pure {
        assertEq(
            abi.encodeCall(AdministrativeIntentAbi.transferOwnership, (arbitraryAccount)),
            bytes.concat(hex"f2fde38b", bytes32(uint256(uint160(arbitraryAccount))))
        );
        assertEq(
            abi.encodeCall(AdministrativeIntentAbi.grantRole, (arbitraryRole, arbitraryAccount)),
            bytes.concat(hex"2f2ff15d", arbitraryRole, bytes32(uint256(uint160(arbitraryAccount))))
        );
        assertEq(
            abi.encodeCall(AdministrativeIntentAbi.revokeRole, (arbitraryRole, arbitraryAccount)),
            bytes.concat(hex"d547741f", arbitraryRole, bytes32(uint256(uint160(arbitraryAccount))))
        );
        assertEq(
            abi.encodeCall(AdministrativeIntentAbi.renounceRole, (arbitraryRole, arbitraryAccount)),
            bytes.concat(hex"36568abe", arbitraryRole, bytes32(uint256(uint160(arbitraryAccount))))
        );
    }
}
