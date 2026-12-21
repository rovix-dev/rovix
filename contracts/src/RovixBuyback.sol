// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IOwned, IRovixProtocol} from "./Interfaces.sol";
import {ISwapRouter02} from "./external/ISwapRouter02.sol";

interface IBurnable {
    function burn(uint256 amount) external;
}

/// @title RovixBuyback
/// @notice Buys $TOKEN with collected fees and burns it in the same transaction.
///         There is no way to take USDC or tokens out.
contract RovixBuyback is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    IRovixProtocol public immutable protocol;
    IERC20 public immutable usdc;
    IERC20 public immutable token;
    ISwapRouter02 public immutable router;

    uint256 public totalSpent;
    uint256 public totalBurned;

    event BoughtAndBurned(uint256 usdcSpent, uint256 tokensBurned);

    error NotAdmin();
    error BadPath();
    error MinimumRequired();
    error BelowMinimum();

    constructor(IRovixProtocol protocol_, IERC20 token_, ISwapRouter02 router_) {
        protocol = protocol_;
        usdc = IERC20(protocol_.usdc());
        token = token_;
        router = router_;
    }

    /// @param path Uniswap v3 path from USDC to the token.
    /// @param minTokens Slippage floor. Zero is refused.
    function buyAndBurn(bytes calldata path, uint256 amountIn, uint256 minTokens) external nonReentrant {
        if (msg.sender != IOwned(address(protocol)).owner()) revert NotAdmin();
        if (minTokens == 0) revert MinimumRequired();
        if (
            path.length < 43 || address(bytes20(path[:20])) != address(usdc)
                || address(bytes20(path[path.length - 20:])) != address(token)
        ) revert BadPath();

        uint256 usdcBefore = usdc.balanceOf(address(this));
        usdc.forceApprove(address(router), amountIn);
        router.exactInput(ISwapRouter02.ExactInputParams(path, address(this), amountIn, minTokens));
        usdc.forceApprove(address(router), 0);

        uint256 bought = token.balanceOf(address(this));
        if (bought < minTokens) revert BelowMinimum();
        try IBurnable(address(token)).burn(bought) {} catch {}
        uint256 left = token.balanceOf(address(this));
        if (left != 0) token.safeTransfer(DEAD, left);

        uint256 spent = usdcBefore - usdc.balanceOf(address(this));
        totalSpent += spent;
        totalBurned += bought;
        emit BoughtAndBurned(spent, bought);
    }
}
