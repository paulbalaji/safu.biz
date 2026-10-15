// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Deliberately mutable and nonstandard local browser fixture. Never deploy publicly.
contract GuidedTransferToken {
    mapping(address => uint256) public balanceOf;
    uint8 public decimals;
    string public symbol = "LOCAL";
    bool private immutable FALSE_RETURN;

    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor(address holder, uint256 amount, bool returnFalse) {
        balanceOf[holder] = amount;
        decimals = 6;
        FALSE_RETURN = returnFalse;
    }

    function changeMetadata(uint8 nextDecimals, string calldata nextSymbol) external {
        decimals = nextDecimals;
        symbol = nextSymbol;
    }

    function transfer(address recipient, uint256 amount) external returns (bool) {
        if (FALSE_RETURN) return false;
        require(recipient != address(0), "zero recipient");
        require(balanceOf[msg.sender] >= amount, "insufficient balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[recipient] += amount;
        emit Transfer(msg.sender, recipient, amount);
        return true;
    }
}
