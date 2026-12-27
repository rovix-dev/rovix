// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice What an account needs to know about the protocol it belongs to.
interface IRovixProtocol {
    function usdc() external view returns (address);
    function settlement() external view returns (address);
    function reserve() external view returns (address);
    function revenue() external view returns (address);
    function standardFeeBps() external view returns (uint16);
    function stocks() external view returns (address);
    function paused() external view returns (bool);
    function isAccount(address account) external view returns (bool);
}

interface IOwned {
    function owner() external view returns (address);
}

/// @dev One payment, signed by the agent. The fee ceiling is part of what it signs.
struct Payment {
    uint256 agentId;
    address payee;
    uint256 amount;
    uint256 maxFee;
    uint256 nonce;
    uint256 deadline;
    bytes32 ref;
}

/// @dev A tokenized stock, the pool it is sold in and the feed its price is checked against.
struct Stock {
    address token;
    address pool;
    address feed;
}

/// @dev Running total an agent owes one payee, signed by the agent.
struct Voucher {
    address holder;
    address signer;
    address payee;
    uint256 amount;
    uint256 fee;
}

interface IRovixAccount {
    function pay(Payment calldata p, uint256 fee, bytes calldata signature) external;
    function payWithStock(Payment calldata p, uint256 fee, address stock, uint256 maxIn, bytes calldata signature) external;
    function chargeModels(uint256 agentId, uint256 amount, uint256 nonce) external;
}

interface IRovixStocks {
    function buyUsdc(address stock, uint256 usdcOut, uint256 maxIn, uint256 slippageBps) external returns (uint256 spent);
}

interface IRovixReserve {
    function issue(uint256 amount) external;
    function redeem(uint256 amount) external returns (uint256 paidOut);
    function allocate(address signer, uint256 amount) external;
    function requestRelease(address signer, uint256 amount) external;
    function completeRelease(address signer) external returns (uint256 amount);
    function claim(Voucher calldata v, uint256 amount, uint256 fee, bytes calldata signature) external;
}
