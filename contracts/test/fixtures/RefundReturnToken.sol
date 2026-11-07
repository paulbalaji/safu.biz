// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Nonstandard refund-return fixture for owned local tests. Never deploy publicly.
contract RefundReturnToken {
    mapping(address => uint256) public balanceOf;
    bool private immutable SHORT_RETURN;

    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor(address holder, uint256 amount, bool shortReturn) {
        balanceOf[holder] = amount;
        SHORT_RETURN = shortReturn;
    }

    function transfer(address recipient, uint256 amount) external {
        require(recipient != address(0), "zero recipient");
        require(balanceOf[msg.sender] >= amount, "insufficient balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[recipient] += amount;
        emit Transfer(msg.sender, recipient, amount);
        if (SHORT_RETURN) {
            assembly ("memory-safe") {
                mstore(0, 1)
                return(31, 1)
            }
        }
    }
}
