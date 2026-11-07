// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { RefundReturnToken } from "./fixtures/RefundReturnToken.sol";

contract RefundReturnTokenTest is Test {
    function testEmptyReturnTransfers() public {
        _assertTransfer(false, hex"");
    }

    function testShortReturnTransfers() public {
        _assertTransfer(true, hex"01");
    }

    function _assertTransfer(bool shortReturn, bytes memory expected) private {
        RefundReturnToken token = new RefundReturnToken(address(this), 100, shortReturn);
        address recipient = address(0xBEEF);
        (bool success, bytes memory result) =
            address(token).call(abi.encodeCall(RefundReturnToken.transfer, (recipient, 25)));
        assertTrue(success);
        assertEq(result, expected);
        assertEq(token.balanceOf(address(this)), 75);
        assertEq(token.balanceOf(recipient), 25);
    }
}
