// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IPool} from "./external/IPool.sol";
import {IPriceFeed} from "./external/IPriceFeed.sol";

struct Market {
    address token;
    address pool;
    address feed;
    /// @dev Older than this and the feed's price is not used to trade.
    uint32 maxAge;
}

/// @title RovixMarkets
/// @notice The markets a desk can trade, each with one pool and one price feed, all fixed when
///         this is deployed. Swaps for whoever calls, with their own tokens.
/// @dev Holds nothing between transactions and has no admin.
contract RovixMarkets is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    struct Listing {
        address pool;
        address feed;
        bool isToken0;
        uint32 maxAge;
        uint256 scale;
    }

    uint160 private constant MIN_PRICE = 4295128740;
    uint160 private constant MAX_PRICE = 1461446703485210103287273052203988822378723970341;

    IERC20 public immutable usdc;
    mapping(address token => Listing) public listing;
    address[] private _tokens;

    address private transient _pool;
    address private transient _payer;
    address private transient _token;
    uint256 private transient _most;

    error NotListed();
    error BadListing();
    error StalePrice();
    error NotThePool();
    error TookTooMuch();

    constructor(IERC20 usdc_, Market[] memory list) {
        usdc = usdc_;
        for (uint256 i; i < list.length; ++i) {
            Market memory m = list[i];
            address t0 = IPool(m.pool).token0();
            address t1 = IPool(m.pool).token1();
            bool first = t0 == m.token && t1 == address(usdc_);
            if (!first && !(t0 == address(usdc_) && t1 == m.token)) revert BadListing();
            if (listing[m.token].pool != address(0) || m.maxAge == 0) revert BadListing();
            // Value in USDC units = units * price / scale.
            uint256 scale = 10 ** (uint256(IERC20Metadata(m.token).decimals()) + IPriceFeed(m.feed).decimals() - 6);
            listing[m.token] = Listing(m.pool, m.feed, first, m.maxAge, scale);
            _tokens.push(m.token);
        }
    }

    function tokens() external view returns (address[] memory) {
        return _tokens;
    }

    /// @notice What some units are worth in USDC at the feed's price. With `fresh`, reverts if
    ///         that price is too old to trade on.
    function worth(address token, uint256 units, bool fresh) public view returns (uint256) {
        Listing memory l = listing[token];
        if (l.pool == address(0)) revert NotListed();
        (, int256 answer,, uint256 updatedAt,) = IPriceFeed(l.feed).latestRoundData();
        if (answer <= 0 || (fresh && updatedAt + l.maxAge < block.timestamp)) revert StalePrice();
        return (units * uint256(answer)) / l.scale;
    }

    /// @notice Swap up to `amountIn` of USDC for a token, or of a token for USDC. The result goes
    ///         to the caller, who has to check it. Unused input is never taken.
    function swap(address token, bool buy, uint256 amountIn) external nonReentrant {
        Listing memory l = listing[token];
        if (l.pool == address(0)) revert NotListed();
        (_pool, _payer, _token, _most) = (l.pool, msg.sender, buy ? address(usdc) : token, amountIn);
        bool zeroForOne = buy != l.isToken0;
        IPool(l.pool).swap(msg.sender, zeroForOne, int256(amountIn), zeroForOne ? MIN_PRICE : MAX_PRICE, "");
        (_pool, _payer, _token, _most) = (address(0), address(0), address(0), 0);
    }

    /// @dev Uniswap v3 and Aerodrome Slipstream pools both ask for payment through this call.
    function uniswapV3SwapCallback(int256 amount0, int256 amount1, bytes calldata) external {
        if (msg.sender != _pool || _pool == address(0)) revert NotThePool();
        uint256 owed = uint256(amount0 > 0 ? amount0 : amount1);
        if (owed > _most) revert TookTooMuch();
        _most -= owed;
        IERC20(_token).safeTransferFrom(_payer, msg.sender, owed);
    }
}
