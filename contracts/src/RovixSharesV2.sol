// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IPool} from "./external/IPool.sol";
import {IPriceFeed} from "./external/IPriceFeed.sol";
import {IOwned, IRovixProtocol, Stock} from "./Interfaces.sol";
import {RovixAccount} from "./RovixAccount.sol";
import {RovixSettlement} from "./RovixSettlement.sol";
import {RovixVaultV2} from "./RovixVaultV2.sol";
import {SharePayment, SharesPaid} from "./SharesInterfaces.sol";
import {IRovixSharesV2} from "./SharesInterfacesV2.sol";

/// @title RovixSharesV2
/// @notice Paying with tokenized stocks. Opens a vault for each Rovix account, keeps the list
///         of stocks that can be used with their price feeds, submits what agents signed and
///         announces what was paid. Stands beside the main contracts and changes none of them.
///
///         What the admin can do: take a stock off the list at once, and put one on after two
///         days in the open. A new price feed or pool for a stock means both. What it cannot
///         do: move, freeze or withdraw what a vault holds, or touch a limit.
contract RovixSharesV2 is IRovixSharesV2, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    struct Listing {
        address pool;
        address feed;
        bool isToken0;
        uint256 scale;
    }

    struct Item {
        address vault;
        SharePayment payment;
        uint256 fee;
        bytes signature;
    }

    struct ModelItem {
        address vault;
        uint256 agentId;
        address stock;
        uint256 amount;
        uint256 nonce;
    }

    /// @notice Some stock feeds stop at the close and hold over weekends and holidays. Older
    ///         than this and there is no fair price, so nothing is paid with that stock.
    uint256 public constant MAX_PRICE_AGE = 4 days;
    uint256 public constant LISTING_DELAY = 2 days;
    uint256 public constant LISTING_WINDOW = 14 days;
    /// @notice The furthest below the feed price that collected fees are sold.
    uint256 public constant FEE_SLIPPAGE_BPS = 200;
    /// @dev Checked before each item, so one that runs out of gas is never reported as failed.
    uint256 public constant GAS_PER_ITEM = 1_000_000;

    uint160 private constant MIN_PRICE = 4295128740;
    uint160 private constant MAX_PRICE = 1461446703485210103287273052203988822378723970341;

    IRovixProtocol public immutable protocol;
    IERC20 public immutable usdc;
    address public immutable vaultImplementation;
    uint256 public immutable deployedAt;

    mapping(address stock => Listing) public listing;
    address[] private _stocks;
    /// @notice When an announced listing may start, by the hash of exactly what was announced.
    mapping(bytes32 what => uint256) public readyAt;
    mapping(address vault => address account) public accountOf;

    address private transient _pool;
    address private transient _payer;
    address private transient _token;
    uint256 private transient _most;
    uint256 private transient _taken;

    event VaultOpened(address indexed account, address vault);
    event Paid(address indexed account, uint256 indexed agentId, address indexed payee, SharesPaid paid);
    event ModelsPaid(
        address indexed account, uint256 indexed agentId, address indexed stock, uint256 amount, uint256 units, uint256 nonce
    );
    event LineSet(address indexed account, address indexed stock, uint256 keep);
    event PaymentFailed(address indexed vault, uint256 indexed agentId, uint256 nonce, bytes reason);
    event ListingAnnounced(address indexed stock, address pool, address feed, uint256 readyAt);
    event Listed(address indexed stock, address pool, address feed);
    event Unlisted(address indexed stock);
    event FeesSold(address indexed stock, uint256 units, uint256 usdcOut);

    error NotAdmin();
    error NotOperator();
    error NotAnAccount();
    error NotAVault();
    error NotOwner();
    error NotReady();
    error NotListed();
    error BadListing();
    error StalePrice();
    error PriceTooFar();
    error NotThePool();
    error NotEnoughGas();

    modifier onlyAdmin() {
        if (msg.sender != IOwned(address(protocol)).owner()) revert NotAdmin();
        _;
    }

    /// @dev The same operators as the main contracts, so a new one has the same two days' notice.
    modifier onlyOperator() {
        if (!RovixSettlement(protocol.settlement()).isOperator(msg.sender)) revert NotOperator();
        _;
    }

    constructor(IRovixProtocol protocol_, Stock[] memory first) {
        protocol = protocol_;
        usdc = IERC20(protocol_.usdc());
        deployedAt = block.number;
        vaultImplementation = address(new RovixVaultV2(this, protocol_));
        for (uint256 i; i < first.length; ++i) {
            _list(first[i]);
        }
    }

    // ------------------------------------------------------------------
    // Vaults
    // ------------------------------------------------------------------

    /// @notice An account's vault address, known before it is opened. Anything sent there early
    ///         is waiting when it opens.
    function vaultOf(address account) public view returns (address) {
        return Clones.predictDeterministicAddress(vaultImplementation, bytes32(uint256(uint160(account))));
    }

    /// @notice Open an account's vault. Anyone can, since it only ever obeys the account's owner.
    function open(address account) public returns (address vault) {
        if (!protocol.isAccount(account)) revert NotAnAccount();
        vault = Clones.cloneDeterministic(vaultImplementation, bytes32(uint256(uint160(account))));
        accountOf[vault] = account;
        RovixVaultV2(payable(vault)).open(RovixAccount(account));
        emit VaultOpened(account, vault);
    }

    /// @notice Open a vault and choose what one agent may use, in one transaction.
    function openWith(address account, uint256 agentId, address[] calldata stocks_, uint256[] calldata units)
        external
        returns (address vault)
    {
        if (msg.sender != RovixAccount(account).owner()) revert NotOwner();
        vault = open(account);
        RovixVaultV2(payable(vault)).setBudgets(agentId, stocks_, units);
    }

    // ------------------------------------------------------------------
    // Payments
    // ------------------------------------------------------------------

    /// @notice Settle payments one by one. A failure is reported and skipped.
    function settle(Item[] calldata items) external onlyOperator {
        for (uint256 i; i < items.length; ++i) {
            if (gasleft() < GAS_PER_ITEM) revert NotEnoughGas();
            Item calldata it = items[i];
            if (accountOf[it.vault] == address(0)) {
                emit PaymentFailed(it.vault, it.payment.agentId, it.payment.nonce, "unknown vault");
                continue;
            }
            try RovixVaultV2(payable(it.vault)).pay(it.payment, it.fee, it.signature) {}
            catch (bytes memory reason) {
                emit PaymentFailed(it.vault, it.payment.agentId, it.payment.nonce, reason);
            }
        }
    }

    /// @notice Charge agents for the AI models they used, where their owner pays with stock.
    function chargeModels(ModelItem[] calldata items) external onlyOperator {
        for (uint256 i; i < items.length; ++i) {
            if (gasleft() < GAS_PER_ITEM) revert NotEnoughGas();
            ModelItem calldata it = items[i];
            if (accountOf[it.vault] == address(0)) {
                emit PaymentFailed(it.vault, it.agentId, it.nonce, "unknown vault");
                continue;
            }
            try RovixVaultV2(payable(it.vault)).chargeModels(it.agentId, it.stock, it.amount, it.nonce) {}
            catch (bytes memory reason) {
                emit PaymentFailed(it.vault, it.agentId, it.nonce, reason);
            }
        }
    }

    /// @dev Vaults report here, so there is one place to follow.
    function record(uint256 agentId, address payee, SharesPaid calldata paid) external {
        emit Paid(_reporting(), agentId, payee, paid);
    }

    function recordModels(uint256 agentId, address stock, uint256 amount, uint256 units, uint256 nonce) external {
        emit ModelsPaid(_reporting(), agentId, stock, amount, units, nonce);
    }

    function recordLine(address stock, uint256 keep) external {
        emit LineSet(_reporting(), stock, keep);
    }

    function _reporting() private view returns (address account) {
        account = accountOf[msg.sender];
        if (account == address(0)) revert NotAVault();
    }

    // ------------------------------------------------------------------
    // Prices and sales
    // ------------------------------------------------------------------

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

    /// @notice What some of a stock is worth at the feed price, in USDC units, rounded down.
    function worth(address stock, uint256 units) public view returns (uint256) {
        return (units * priceOf(stock)) / listing[stock].scale;
    }

    /// @notice How much of a stock is worth `usdcAmount` at the feed price, rounded up.
    function unitsFor(address stock, uint256 usdcAmount) public view returns (uint256) {
        uint256 price = priceOf(stock);
        return (usdcAmount * listing[stock].scale + price - 1) / price;
    }

    /// @notice The most stock that may be sold for `usdcOut`, given how far from the feed price
    ///         the caller accepts.
    function mostFor(address stock, uint256 usdcOut, uint256 slippageBps) public view returns (uint256) {
        uint256 price = priceOf(stock);
        return (usdcOut * listing[stock].scale * (10_000 + slippageBps)) / (price * 10_000) + 1;
    }

    /// @notice Get exactly `usdcOut` for the caller, taking at most `maxIn` of its stock.
    function buyUsdc(address stock, uint256 usdcOut, uint256 maxIn, uint256 slippageBps) external nonReentrant {
        uint256 fair = mostFor(stock, usdcOut, slippageBps);
        _swap(stock, msg.sender, -int256(usdcOut), maxIn < fair ? maxIn : fair);
    }

    /// @notice Turn fees collected in a stock into USDC for RovixRevenue, close to the feed price.
    function sellFees(address stock) external onlyOperator nonReentrant returns (uint256 usdcOut) {
        uint256 units = IERC20(stock).balanceOf(address(this));
        uint256 fair = worth(stock, units);
        address revenue = protocol.revenue();
        uint256 before = usdc.balanceOf(revenue);
        _swap(stock, address(this), int256(units), units);
        usdcOut = usdc.balanceOf(revenue) - before;
        if (usdcOut < (fair * (10_000 - FEE_SLIPPAGE_BPS)) / 10_000) revert PriceTooFar();
        emit FeesSold(stock, units, usdcOut);
    }

    /// @dev Negative asks for exactly that much USDC, positive sells exactly that much stock.
    function _swap(address stock, address payer, int256 amount, uint256 most) private {
        Listing memory l = listing[stock];
        (_pool, _payer, _token, _most, _taken) = (l.pool, payer, stock, most, 0);
        IPool(l.pool).swap(
            payer == address(this) ? protocol.revenue() : payer, l.isToken0, amount, l.isToken0 ? MIN_PRICE : MAX_PRICE, ""
        );
        (_pool, _payer, _token, _most, _taken) = (address(0), address(0), address(0), 0, 0);
    }

    /// @dev Uniswap v3 and Aerodrome Slipstream pools both ask for payment through this call.
    function uniswapV3SwapCallback(int256 amount0, int256 amount1, bytes calldata) external {
        if (msg.sender != _pool || _pool == address(0)) revert NotThePool();
        uint256 owed = uint256(amount0 > 0 ? amount0 : amount1);
        _taken += owed;
        if (_taken > _most) revert PriceTooFar();
        if (_payer == address(this)) IERC20(_token).safeTransfer(msg.sender, owed);
        else IERC20(_token).safeTransferFrom(_payer, msg.sender, owed);
    }

    // ------------------------------------------------------------------
    // The list: admin only
    // ------------------------------------------------------------------

    /// @notice Say in public which stock is coming, with its pool and price feed. It can start
    ///         two days later, exactly as announced.
    function announce(Stock calldata s) external onlyAdmin {
        uint256 at = block.timestamp + LISTING_DELAY;
        readyAt[keccak256(abi.encode(s))] = at;
        emit ListingAnnounced(s.token, s.pool, s.feed, at);
    }

    function start(Stock calldata s) external onlyAdmin {
        bytes32 what = keccak256(abi.encode(s));
        uint256 at = readyAt[what];
        if (at == 0 || block.timestamp < at || block.timestamp > at + LISTING_WINDOW) revert NotReady();
        delete readyAt[what];
        _list(s);
    }

    /// @notice Stop payments in a stock at once. Owners can still take theirs out.
    function unlist(address stock) external onlyAdmin {
        if (listing[stock].pool == address(0)) revert NotListed();
        delete listing[stock];
        for (uint256 i; i < _stocks.length; ++i) {
            if (_stocks[i] == stock) {
                _stocks[i] = _stocks[_stocks.length - 1];
                _stocks.pop();
                break;
            }
        }
        emit Unlisted(stock);
    }

    function _list(Stock memory s) private {
        address t0 = IPool(s.pool).token0();
        address t1 = IPool(s.pool).token1();
        bool isToken0 = t0 == s.token && t1 == address(usdc);
        if (!isToken0 && !(t0 == address(usdc) && t1 == s.token)) revert BadListing();
        if (listing[s.token].pool != address(0)) revert BadListing();
        // Value in USDC units = units * price / scale.
        uint256 scale = 10 ** (uint256(IERC20Metadata(s.token).decimals()) + IPriceFeed(s.feed).decimals() - 6);
        listing[s.token] = Listing(s.pool, s.feed, isToken0, scale);
        _stocks.push(s.token);
        priceOf(s.token); // One without a live price is not worth listing.
        emit Listed(s.token, s.pool, s.feed);
    }
}
