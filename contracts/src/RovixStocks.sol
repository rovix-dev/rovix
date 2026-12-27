// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IPool} from "./external/IPool.sol";
import {IPriceFeed} from "./external/IPriceFeed.sol";
import {Stock} from "./Interfaces.sol";

/// @title RovixStocks
/// @notice Turns just enough of a tokenized stock into an exact amount of USDC, so a bill
///         can be paid from a holding in one transaction. The caller keeps the rest.
///
///         The list of stocks, their pools and their price feeds is fixed when this is
///         deployed. Nobody can add a token, or point one at another pool, afterwards.
/// @dev Holds nothing between transactions and has no admin.
contract RovixStocks is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    struct Listing {
        address pool;
        address feed;
        bool isToken0;
        uint256 scale;
    }

    /// @notice Stock feeds stop at the close and hold over weekends and holidays. Older
    ///         than this and there is no fair price to compare with, so nothing is sold.
    uint256 public constant MAX_PRICE_AGE = 4 days;

    uint160 private constant MIN_PRICE = 4295128740;
    uint160 private constant MAX_PRICE = 1461446703485210103287273052203988822378723970341;

    IERC20 public immutable usdc;
    mapping(address stock => Listing) public listing;
    address[] private _stocks;

    address private transient _pool;
    address private transient _payer;
    address private transient _token;
    uint256 private transient _most;
    uint256 private transient _paid;

    error NotListed();
    error BadListing();
    error StalePrice();
    error PriceTooFar();
    error NotThePool();

    constructor(IERC20 usdc_, Stock[] memory list) {
        usdc = usdc_;
        for (uint256 i; i < list.length; ++i) {
            Stock memory s = list[i];
            address t0 = IPool(s.pool).token0();
            address t1 = IPool(s.pool).token1();
            bool first = t0 == s.token && t1 == address(usdc_);
            if (!first && !(t0 == address(usdc_) && t1 == s.token)) revert BadListing();
            if (listing[s.token].pool != address(0)) revert BadListing();
            // Value in USDC units = units * price / scale.
            uint256 scale = 10 ** (uint256(IERC20Metadata(s.token).decimals()) + IPriceFeed(s.feed).decimals() - 6);
            listing[s.token] = Listing(s.pool, s.feed, first, scale);
            _stocks.push(s.token);
        }
    }

    function stocks() external view returns (address[] memory) {
        return _stocks;
    }

    /// @notice The feed price, in the feed's own decimals. Reverts if it is too old to use.
    function priceOf(address stock) public view returns (uint256) {
        Listing memory l = listing[stock];
        if (l.pool == address(0)) revert NotListed();
        (, int256 answer,, uint256 updatedAt,) = IPriceFeed(l.feed).latestRoundData();
        if (answer <= 0 || updatedAt + MAX_PRICE_AGE < block.timestamp) revert StalePrice();
        return uint256(answer);
    }

    /// @notice The most stock that may be spent for `usdcOut`, given how far from the feed
    ///         price the caller accepts.
    function mostFor(address stock, uint256 usdcOut, uint256 slippageBps) public view returns (uint256) {
        uint256 price = priceOf(stock);
        return (usdcOut * listing[stock].scale * (10_000 + slippageBps)) / (price * 10_000) + 1;
    }

    /// @notice Get exactly `usdcOut` for the caller, spending at most `maxIn` of its stock.
    /// @return spent How much stock it took.
    function buyUsdc(address stock, uint256 usdcOut, uint256 maxIn, uint256 slippageBps)
        external
        nonReentrant
        returns (uint256 spent)
    {
        uint256 fair = mostFor(stock, usdcOut, slippageBps);
        Listing memory l = listing[stock];
        (_pool, _payer, _token, _most) = (l.pool, msg.sender, stock, maxIn < fair ? maxIn : fair);
        _paid = 0;
        IPool(l.pool).swap(msg.sender, l.isToken0, -int256(usdcOut), l.isToken0 ? MIN_PRICE : MAX_PRICE, "");
        spent = _paid;
        (_pool, _payer, _token, _most) = (address(0), address(0), address(0), 0);
    }

    /// @dev Uniswap v3 and Aerodrome Slipstream pools both ask for payment through this call.
    function uniswapV3SwapCallback(int256 amount0, int256 amount1, bytes calldata) external {
        if (msg.sender != _pool || _pool == address(0)) revert NotThePool();
        uint256 owed = uint256(amount0 > 0 ? amount0 : amount1);
        _paid += owed;
        if (_paid > _most) revert PriceTooFar();
        IERC20(_token).safeTransferFrom(_payer, msg.sender, owed);
    }
}
