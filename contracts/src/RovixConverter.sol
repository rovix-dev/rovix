// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IOwned, IRovixProtocol} from "./Interfaces.sol";
import {ISwapRouter02} from "./external/ISwapRouter02.sol";

/// @title RovixConverter
/// @notice Sells an eligible tokenized stock for USDC and puts the USDC straight into a
///         Rovix account. Assets are listed by contract address, never by ticker.
/// @dev Holds nothing between transactions.
contract RovixConverter is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @notice Ceiling on the conversion spread.
    uint256 public constant MAX_SPREAD_BPS = 100;

    IRovixProtocol public immutable protocol;
    IERC20 public immutable usdc;
    ISwapRouter02 public immutable router;

    uint16 public spreadBps;
    mapping(address asset => bool) public isEligible;

    event AssetSet(address indexed asset, bool eligible);
    event SpreadSet(uint16 bps);
    event Converted(
        address indexed account, address indexed seller, address indexed asset, uint256 amountIn, uint256 usdcOut, uint256 spread
    );

    error NotAdmin();
    error NotEligible();
    error NotAnAccount();
    error SpreadTooHigh();
    error Expired();
    error BelowMinimum();
    error ZeroAmount();

    modifier onlyAdmin() {
        if (msg.sender != IOwned(address(protocol)).owner()) revert NotAdmin();
        _;
    }

    constructor(IRovixProtocol protocol_, ISwapRouter02 router_) {
        protocol = protocol_;
        usdc = IERC20(protocol_.usdc());
        router = router_;
    }

    function setAsset(address asset, bool eligible) external onlyAdmin {
        if (asset.code.length == 0 || asset == address(usdc)) revert NotEligible();
        isEligible[asset] = eligible;
        emit AssetSet(asset, eligible);
    }

    function setSpread(uint16 bps) external onlyAdmin {
        if (bps > MAX_SPREAD_BPS) revert SpreadTooHigh();
        spreadBps = bps;
        emit SpreadSet(bps);
    }

    /// @param minUsdc The least USDC the account must receive, after the spread.
    function convert(address asset, uint24 poolFee, uint256 amountIn, uint256 minUsdc, address account, uint256 deadline)
        external
        nonReentrant
        returns (uint256 credited)
    {
        if (block.timestamp > deadline) revert Expired();
        if (!isEligible[asset]) revert NotEligible();
        if (!protocol.isAccount(account)) revert NotAnAccount();
        if (amountIn == 0) revert ZeroAmount();

        IERC20(asset).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(asset).forceApprove(address(router), amountIn);
        uint256 before = usdc.balanceOf(address(this));
        router.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: asset,
                tokenOut: address(usdc),
                fee: poolFee,
                recipient: address(this),
                amountIn: amountIn,
                amountOutMinimum: minUsdc,
                sqrtPriceLimitX96: 0
            })
        );
        // Measured, not reported: the router's return value is not trusted.
        uint256 received = usdc.balanceOf(address(this)) - before;
        uint256 spread = (received * spreadBps) / 10_000;
        credited = received - spread;
        if (credited < minUsdc) revert BelowMinimum();

        usdc.safeTransfer(account, credited);
        if (spread != 0) usdc.safeTransfer(protocol.revenue(), spread);
        emit Converted(account, msg.sender, asset, amountIn, credited, spread);
    }
}
