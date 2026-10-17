// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";

/// @dev Original ABI-only oracle; this does not attest any deployed interface or behavior.
interface UpgradeTimelockIntentAbi {
    function upgradeTo(address implementation) external;
    function upgradeToAndCall(address implementation, bytes calldata setup) external;
    function upgrade(address proxy, address implementation) external;
    function upgradeAndCall(address proxy, address implementation, bytes calldata setup) external;
    function schedule(
        address target,
        uint256 value,
        bytes calldata payload,
        bytes32 predecessor,
        bytes32 salt,
        uint256 delay
    ) external;
    function execute(
        address target,
        uint256 value,
        bytes calldata payload,
        bytes32 predecessor,
        bytes32 salt
    ) external;
    function cancel(bytes32 operationId) external;
}

contract UpgradeTimelockIntentAbiOracleTest is Test {
    function testCompilerVectors() public {
        address implementation = address(0x3333333333333333333333333333333333333333);
        address proxy = address(0x2222222222222222222222222222222222222222);
        bytes32 predecessor = bytes32(uint256(11));
        bytes32 salt = bytes32(type(uint256).max);
        emit log_named_bytes(
            "upgradeTo", abi.encodeCall(UpgradeTimelockIntentAbi.upgradeTo, (implementation))
        );
        emit log_named_bytes(
            "upgrade", abi.encodeCall(UpgradeTimelockIntentAbi.upgrade, (proxy, implementation))
        );
        emit log_named_bytes("cancel", abi.encodeCall(UpgradeTimelockIntentAbi.cancel, (salt)));
        bytes memory pattern =
            hex"0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2021";
        for (uint256 length = 0; length <= 33; length++) {
            if (length != 0 && length != 31 && length != 32 && length != 33) continue;
            bytes memory payload = new bytes(length);
            for (uint256 index = 0; index < length; index++) {
                payload[index] = pattern[index];
            }
            emit log_named_uint("length", length);
            emit log_named_bytes(
                "upgradeToAndCall",
                abi.encodeCall(UpgradeTimelockIntentAbi.upgradeToAndCall, (implementation, payload))
            );
            emit log_named_bytes(
                "upgradeAndCall",
                abi.encodeCall(
                    UpgradeTimelockIntentAbi.upgradeAndCall, (proxy, implementation, payload)
                )
            );
            emit log_named_bytes(
                "schedule",
                abi.encodeCall(
                    UpgradeTimelockIntentAbi.schedule,
                    (proxy, type(uint256).max, payload, predecessor, salt, type(uint256).max)
                )
            );
            emit log_named_bytes(
                "execute",
                abi.encodeCall(
                    UpgradeTimelockIntentAbi.execute,
                    (proxy, type(uint256).max, payload, predecessor, salt)
                )
            );
            assertWords(proxy, implementation, payload, predecessor, salt, type(uint256).max);
        }
        assertWords(address(0), address(0), hex"", bytes32(0), bytes32(0), 0);
    }

    /// @dev Compiler encoder checked against separate literal selectors and canonical ABI words.
    function testFuzzCompilerWords(
        address proxy,
        address implementation,
        bytes memory payload,
        bytes32 predecessor,
        bytes32 salt,
        uint256 value
    ) public pure {
        assertWords(proxy, implementation, payload, predecessor, salt, value);
    }

    function assertWords(
        address proxy,
        address implementation,
        bytes memory payload,
        bytes32 predecessor,
        bytes32 salt,
        uint256 value
    ) private pure {
        bytes memory tail = bytes.concat(
            bytes32(payload.length), payload, new bytes((32 - payload.length % 32) % 32)
        );
        bytes32 proxyWord = bytes32(uint256(uint160(proxy)));
        bytes32 implementationWord = bytes32(uint256(uint160(implementation)));
        assertEq(
            abi.encodeCall(UpgradeTimelockIntentAbi.upgradeTo, (implementation)),
            bytes.concat(hex"3659cfe6", implementationWord)
        );
        assertEq(
            abi.encodeCall(UpgradeTimelockIntentAbi.upgrade, (proxy, implementation)),
            bytes.concat(hex"99a88ec4", proxyWord, implementationWord)
        );
        assertEq(
            abi.encodeCall(UpgradeTimelockIntentAbi.cancel, (salt)),
            bytes.concat(hex"c4d252f5", salt)
        );
        assertEq(
            abi.encodeCall(UpgradeTimelockIntentAbi.upgradeToAndCall, (implementation, payload)),
            bytes.concat(hex"4f1ef286", implementationWord, bytes32(uint256(64)), tail)
        );
        assertEq(
            abi.encodeCall(
                UpgradeTimelockIntentAbi.upgradeAndCall, (proxy, implementation, payload)
            ),
            bytes.concat(hex"9623609d", proxyWord, implementationWord, bytes32(uint256(96)), tail)
        );
        assertEq(
            abi.encodeCall(
                UpgradeTimelockIntentAbi.schedule, (proxy, value, payload, predecessor, salt, value)
            ),
            bytes.concat(
                hex"01d5062a",
                proxyWord,
                bytes32(value),
                bytes32(uint256(192)),
                predecessor,
                salt,
                bytes32(value),
                tail
            )
        );
        assertEq(
            abi.encodeCall(
                UpgradeTimelockIntentAbi.execute, (proxy, value, payload, predecessor, salt)
            ),
            bytes.concat(
                hex"134008d3",
                proxyWord,
                bytes32(value),
                bytes32(uint256(160)),
                predecessor,
                salt,
                tail
            )
        );
    }
}
