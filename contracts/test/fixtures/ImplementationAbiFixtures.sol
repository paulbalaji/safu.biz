// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Original synthetic local evidence fixtures, not an OpenZeppelin family attestation.
/// Never deploy publicly. Matching ABI/slot observations do not prove execution dispatch.
contract ImplementationAbiLogic {
    function answer(uint256 value) external pure returns (uint256) {
        return value + 100;
    }
}

contract ImplementationAbiProxy {
    bytes32 internal constant IMPLEMENTATION_SLOT =
        0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    constructor(address implementation) {
        require(implementation != address(0), "zero implementation");
        assembly {
            sstore(IMPLEMENTATION_SLOT, implementation)
        }
    }

    fallback() external payable virtual {
        _delegate();
    }

    function _delegate() internal {
        assembly {
            let implementation := sload(IMPLEMENTATION_SLOT)
            calldatacopy(0, 0, calldatasize())
            let succeeded := delegatecall(gas(), implementation, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch succeeded
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}

/// @notice A caller-dependent selector interception, deliberately not an OZ proxy implementation.
contract ImplementationAbiCallerProxy is ImplementationAbiProxy {
    address private immutable ADMIN;

    error AdminCallRefused();

    constructor(address implementation, address admin) ImplementationAbiProxy(implementation) {
        require(admin != address(0), "zero admin");
        ADMIN = admin;
    }

    fallback() external payable override {
        if (msg.sender == ADMIN) {
            if (msg.sig != ImplementationAbiLogic.answer.selector) revert AdminCallRefused();
            uint256 result = abi.decode(msg.data[4:], (uint256)) + 9000;
            assembly {
                mstore(0, result)
                return(0, 32)
            }
        }
        _delegate();
    }
}

/// @notice Populates the conventional slot but never delegates to its observed address.
contract ImplementationAbiSlotOnly {
    bytes32 private constant IMPLEMENTATION_SLOT =
        0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    constructor(address implementation) {
        assembly {
            sstore(IMPLEMENTATION_SLOT, implementation)
        }
    }

    function answer(uint256 value) external pure returns (uint256) {
        return value + 2000;
    }
}
