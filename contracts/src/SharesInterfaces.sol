// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @dev One payment from a vault, signed by the agent. The amount is in dollars, with USDC's
///      decimals, whatever it is paid in.
struct SharePayment {
    uint256 agentId;
    address payee;
    uint256 amount;
    uint256 maxFee;
    uint256 nonce;
    uint256 deadline;
    bytes32 ref;
    address stock;
    /// @dev The most of the stock that may leave the vault, fee included.
    uint256 maxIn;
    /// @dev True to hand the payee the stock itself, false to sell it and hand over USDC.
    bool inStock;
}

/// @dev What a payment came to. `feeUnits` is the part of `units` that was the fee.
struct SharesPaid {
    bytes32 ref;
    uint256 amount;
    uint256 fee;
    address stock;
    uint256 units;
    uint256 feeUnits;
    bool inStock;
    uint256 nonce;
}

interface IRovixShares {
    function unitsFor(address stock, uint256 usdcAmount) external view returns (uint256);
    function buyUsdc(address stock, uint256 usdcOut, uint256 maxIn, uint256 slippageBps) external;
    function record(uint256 agentId, address payee, SharesPaid calldata paid) external;
    function recordModels(uint256 agentId, address stock, uint256 amount, uint256 units, uint256 nonce) external;
}
