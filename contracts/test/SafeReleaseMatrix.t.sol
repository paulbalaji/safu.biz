// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { SafeExecutionTestBase } from "./SafeExecution.t.sol";

/// @dev These are upstream release sources compiled with Solidity 0.7.6, not
/// subclasses or modified implementations compiled into this 0.8.30 test suite.
abstract contract SafeReleaseTestBase is SafeExecutionTestBase {
    function _deployFixtures() internal override returns (address, address, address) {
        string memory release = _version();
        bool legacy = keccak256(bytes(release)) == keccak256("1.3.0");
        string memory name = legacy ? "GnosisSafe" : "Safe";
        string memory account = string.concat(name, _isL2() ? "L2" : "");
        string memory factory = string.concat(name, "ProxyFactory");
        string memory prefix = string.concat("out/releases/", release, "/");
        return (
            deployCode(string.concat(prefix, account, ".sol/", account, ".json")),
            deployCode(string.concat(prefix, factory, ".sol/", factory, ".json")),
            deployCode(string.concat(prefix, "MultiSendCallOnly.sol/MultiSendCallOnly.json"))
        );
    }
}

contract Safe130Test is SafeReleaseTestBase {
    function _version() internal pure override returns (string memory) {
        return "1.3.0";
    }
}

contract Safe130L2Test is Safe130Test {
    function _isL2() internal pure override returns (bool) {
        return true;
    }
}

contract Safe140Test is SafeReleaseTestBase {
    function _version() internal pure override returns (string memory) {
        return "1.4.0";
    }
}

contract Safe140L2Test is Safe140Test {
    function _isL2() internal pure override returns (bool) {
        return true;
    }
}

contract Safe141Test is SafeReleaseTestBase {
    function _version() internal pure override returns (string memory) {
        return "1.4.1";
    }
}

contract Safe141L2Test is Safe141Test {
    function _isL2() internal pure override returns (bool) {
        return true;
    }
}

contract Safe150Test is SafeReleaseTestBase {
    function _version() internal pure override returns (string memory) {
        return "1.5.0";
    }
}

contract Safe150L2Test is Safe150Test {
    function _isL2() internal pure override returns (bool) {
        return true;
    }
}
