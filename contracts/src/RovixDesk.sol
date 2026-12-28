// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {RovixMarkets} from "./RovixMarkets.sol";

interface IRovixTrade {
    function markets() external view returns (RovixMarkets);
    function usdc() external view returns (IERC20);
    function mostPerDesk() external view returns (uint256);
    function paused() external view returns (bool);
    function isOperator(address who) external view returns (bool);
}

/// @title RovixDesk
/// @notice One agent's trading money. It holds its own USDC and tokens, apart from every other
///         desk and from Rovix accounts.
///
///         - The owner can take everything out, sell, or freeze at any time. Nobody can pause that.
///         - A trade needs the agent's signature, or the owner's standing yes to a plan Rovix runs.
///         - Every trade is checked here: its size, the day's total, how far the price is from the
///           feed, and how much the desk has lost this month.
///         - What a trade buys or sells for always lands back on this desk. No trade can pay
///           anyone else.
/// @dev A minimal proxy that cannot be upgraded.
contract RovixDesk is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @dev Dollars have six decimals.
    struct Limits {
        uint128 perTrade;
        uint128 daily;
        uint16 slippageBps;
        uint16 monthlyLossBps;
    }

    /// @dev `amount` is USDC when buying and the token's own units when selling. `minOut` is the
    ///      other one.
    struct Trade {
        address market;
        bool buy;
        uint256 amount;
        uint256 minOut;
        uint256 nonce;
        uint256 deadline;
    }

    struct Holding {
        address token;
        uint256 units;
        uint256 worth;
    }

    struct State {
        address owner;
        address signer;
        bool frozen;
        bool plans;
        Limits limits;
        uint256 cash;
        uint256 equity;
        uint256 tradedToday;
        uint256 monthStart;
        uint256 putIn;
        uint256 takenOut;
        Holding[] holdings;
    }

    uint256 public constant MAX_SLIPPAGE_BPS = 1_000;
    uint256 public constant LEAST_TRADE = 1e6;
    uint256 public constant SPECK = 1e4;
    bytes32 public constant TRADE_TYPEHASH =
        keccak256("Trade(address market,bool buy,uint256 amount,uint256 minOut,uint256 nonce,uint256 deadline)");
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    IRovixTrade public immutable home;

    address public owner;
    address public signer;
    bool public frozen;
    /// @notice Set by the owner to let Rovix trade a plan here without the agent's signature.
    bool public plans;
    Limits private _limits;
    uint32 private _day;
    uint32 private _month;
    uint256 private _tradedToday;
    /// @dev What the desk was worth when the month began, moved by deposits and withdrawals.
    uint256 private _monthStart;
    uint256 public putIn;
    uint256 public takenOut;
    address[] private _held;
    mapping(uint256 nonce => bool) public nonceUsed;

    event Opened(address indexed owner, address indexed signer, bool plans);
    event LimitsSet(uint256 perTrade, uint256 daily, uint256 slippageBps, uint256 monthlyLossBps);
    event SignerSet(address indexed signer);
    event PlansSet(bool allowed);
    event FrozenSet(bool frozen);
    event Deposited(uint256 amount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount, uint256 worth);
    event Traded(address indexed market, bool buy, uint256 units, uint256 usdc, uint256 nonce);

    error NotOwner();
    error NotOperator();
    error AlreadyOpened();
    error ZeroAddress();
    error ZeroAmount();
    error BadLimits();
    error DeskFrozen();
    error Paused();
    error TradeExpired();
    error NonceAlreadyUsed();
    error BadSignature();
    error TooSmall();
    error OverTradeLimit();
    error OverDailyLimit();
    error LossStop();
    error NotEnough();
    error PriceTooFar();
    error OverDeskLimit();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(IRovixTrade home_) {
        home = home_;
        owner = address(0xdead);
    }

    /// @dev Called once, by RovixTrade, in the transaction that creates the desk and funds it.
    function open(address owner_, address signer_, Limits calldata l, bool plans_, uint256 funded) external {
        if (owner != address(0)) revert AlreadyOpened();
        if (signer_ == address(0)) revert ZeroAddress();
        owner = owner_;
        signer = signer_;
        plans = plans_;
        _setLimits(l);
        _month = _thisMonth();
        _day = _today();
        _monthStart = funded;
        putIn = funded;
        emit Opened(owner_, signer_, plans_);
        emit Deposited(funded);
    }

    // ------------------------------------------------------------------
    // Trading
    // ------------------------------------------------------------------

    /// @notice Make one trade. Only Rovix can submit it, and only with the agent's signature, or
    ///         where the owner lets Rovix run a plan, with none.
    function trade(Trade calldata t, bytes calldata signature) external nonReentrant returns (uint256 out) {
        if (!home.isOperator(msg.sender)) revert NotOperator();
        if (home.paused()) revert Paused();
        if (frozen) revert DeskFrozen();
        if (block.timestamp > t.deadline) revert TradeExpired();
        if (nonceUsed[t.nonce]) revert NonceAlreadyUsed();
        nonceUsed[t.nonce] = true;
        if (signature.length == 0 ? !plans : !SignatureChecker.isValidSignatureNow(signer, hashTrade(t), signature)) {
            revert BadSignature();
        }

        uint256 worthNow = _roll();
        // Selling is always allowed, so a desk that has hit its loss limit can still get out.
        if (t.buy && worthNow * 10_000 <= _monthStart * (10_000 - _limits.monthlyLossBps)) revert LossStop();
        uint256 size = t.buy ? t.amount : home.markets().worth(t.market, t.amount, true);
        if (size < LEAST_TRADE) revert TooSmall();
        if (size > _limits.perTrade) revert OverTradeLimit();
        if (_tradedToday + size > _limits.daily) revert OverDailyLimit();
        _tradedToday += size;
        out = _swap(t.market, t.buy, t.amount, t.minOut, t.nonce);
    }

    /// @dev Swaps, then reverts unless the price was close to the feed.
    function _swap(address token, bool buy, uint256 amount, uint256 minOut, uint256 nonce) private returns (uint256 out) {
        home.markets().worth(token, 0, true); // Listed, and with a price to check against.
        (uint256 units, uint256 dollars) = _exchange(token, buy, amount);
        out = buy ? units : dollars;
        uint256 fair = home.markets().worth(token, units, true);
        uint256 keep = 10_000 - _limits.slippageBps;
        if (out < minOut || (buy ? fair * 10_000 < dollars * keep : dollars * 10_000 < fair * keep)) revert PriceTooFar();
        _track(token, IERC20(token).balanceOf(address(this)) != 0);
        emit Traded(token, buy, units, dollars, nonce);
    }

    /// @dev Reports what really moved, measured from this desk's own balances.
    function _exchange(address token, bool buy, uint256 amount) private returns (uint256 units, uint256 dollars) {
        RovixMarkets m = home.markets();
        IERC20 usdc = home.usdc();
        IERC20 pays = buy ? usdc : IERC20(token);
        uint256 cash = usdc.balanceOf(address(this));
        uint256 had = IERC20(token).balanceOf(address(this));
        if (amount == 0 || amount > (buy ? cash : had)) revert NotEnough();
        pays.forceApprove(address(m), amount);
        m.swap(token, buy, amount);
        pays.forceApprove(address(m), 0);
        uint256 cashNow = usdc.balanceOf(address(this));
        uint256 hasNow = IERC20(token).balanceOf(address(this));
        (units, dollars) = buy ? (hasNow - had, cash - cashNow) : (had - hasNow, cashNow - cash);
    }

    // ------------------------------------------------------------------
    // The owner. None of these depend on Rovix.
    // ------------------------------------------------------------------

    function deposit(uint256 amount) external onlyOwner nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (_roll() + amount > home.mostPerDesk()) revert OverDeskLimit();
        _monthStart += amount;
        putIn += amount;
        home.usdc().safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(amount);
    }

    /// @notice Take out USDC, or any token held here.
    function withdraw(address token, uint256 amount, address to) public onlyOwner nonReentrant {
        _withdraw(token, amount, to);
    }

    /// @notice Take out all of it as it is, USDC and tokens.
    function withdrawAll(address to) external onlyOwner nonReentrant {
        address[] memory held = _held;
        for (uint256 i; i < held.length; ++i) {
            uint256 units = IERC20(held[i]).balanceOf(address(this));
            if (units != 0) _withdraw(held[i], units, to);
        }
        address usdc = address(home.usdc());
        uint256 cash = IERC20(usdc).balanceOf(address(this));
        if (cash != 0) _withdraw(usdc, cash, to);
    }

    /// @notice Sell something held here. The daily total and the freeze do not apply to the owner.
    function sell(address token, uint256 units, uint256 minOut) public onlyOwner nonReentrant returns (uint256) {
        _roll();
        return _swap(token, false, units, minOut, 0);
    }

    /// @notice Sell everything held here and take out the USDC. All of it happens or none of it.
    ///         Anything worth less than a cent is sent out as it is: a speck cannot be sold at a
    ///         fair price, and one sent here by a stranger must not be able to block this.
    /// @param leastUsdc The least USDC to accept for all of it, cash included.
    function sellAllAndWithdraw(address to, uint256 leastUsdc) external onlyOwner nonReentrant {
        _roll();
        address[] memory held = _held;
        for (uint256 i; i < held.length; ++i) {
            uint256 units = IERC20(held[i]).balanceOf(address(this));
            if (units == 0) continue;
            if (_worth(held[i], units) < SPECK) _withdraw(held[i], units, to);
            else _swap(held[i], false, units, 0, 0);
        }
        address usdc = address(home.usdc());
        uint256 cash = IERC20(usdc).balanceOf(address(this));
        if (cash < leastUsdc) revert PriceTooFar();
        if (cash != 0) _withdraw(usdc, cash, to);
    }

    function setLimits(Limits calldata l) external onlyOwner {
        _setLimits(l);
    }

    function setSigner(address signer_) external onlyOwner {
        if (signer_ == address(0)) revert ZeroAddress();
        signer = signer_;
        emit SignerSet(signer_);
    }

    function setPlans(bool allowed) external onlyOwner {
        plans = allowed;
        emit PlansSet(allowed);
    }

    function setFrozen(bool frozen_) external onlyOwner {
        frozen = frozen_;
        emit FrozenSet(frozen_);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// @notice Everything there is to show, in one call.
    function state() external view returns (State memory s) {
        (s.owner, s.signer, s.frozen, s.plans, s.limits) = (owner, signer, frozen, plans, _limits);
        s.cash = home.usdc().balanceOf(address(this));
        s.equity = s.cash;
        s.holdings = new Holding[](_held.length);
        for (uint256 i; i < _held.length; ++i) {
            uint256 units = IERC20(_held[i]).balanceOf(address(this));
            uint256 worth = _worth(_held[i], units);
            s.holdings[i] = Holding(_held[i], units, worth);
            s.equity += worth;
        }
        s.tradedToday = _day == _today() ? _tradedToday : 0;
        s.monthStart = _month == _thisMonth() ? _monthStart : s.equity;
        (s.putIn, s.takenOut) = (putIn, takenOut);
    }

    /// @notice USDC and tokens together, at the feeds' latest prices however old.
    function equity() public view returns (uint256 total) {
        total = home.usdc().balanceOf(address(this));
        for (uint256 i; i < _held.length; ++i) {
            total += _worth(_held[i], IERC20(_held[i]).balanceOf(address(this)));
        }
    }

    function hashTrade(Trade calldata t) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Rovix Desk"), keccak256("1"), block.chainid, address(this))
        );
        bytes32 inner = keccak256(abi.encode(TRADE_TYPEHASH, t.market, t.buy, t.amount, t.minOut, t.nonce, t.deadline));
        return keccak256(abi.encodePacked("\x19\x01", domain, inner));
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    /// @dev Starts a new day or month where one is due, and returns what the desk is worth.
    function _roll() private returns (uint256 worthNow) {
        worthNow = equity();
        if (_day != _today()) (_day, _tradedToday) = (_today(), 0);
        if (_month != _thisMonth()) (_month, _monthStart) = (_thisMonth(), worthNow);
    }

    function _withdraw(address token, uint256 amount, address to) private {
        if (to == address(0) || to == address(this)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 before = _roll();
        bool held = _isHeld(token);
        uint256 value = token == address(home.usdc()) ? amount : held ? _worth(token, amount) : 0;
        // What is left has the same loss behind it as before, so taking money out never trips the
        // loss limit or resets it.
        _monthStart = value >= before ? 0 : (_monthStart * (before - value)) / before;
        takenOut += value;
        IERC20(token).safeTransfer(to, amount);
        if (held) _track(token, IERC20(token).balanceOf(address(this)) != 0);
        emit Withdrawn(token, to, amount, value);
    }

    /// @dev A feed that has stopped must not be able to lock an owner in, so here it counts as zero.
    function _worth(address token, uint256 units) private view returns (uint256) {
        try home.markets().worth(token, units, false) returns (uint256 v) {
            return v;
        } catch {
            return 0;
        }
    }

    function _isHeld(address token) private view returns (bool) {
        for (uint256 i; i < _held.length; ++i) if (_held[i] == token) return true;
        return false;
    }

    function _track(address token, bool holds) private {
        for (uint256 i; i < _held.length; ++i) {
            if (_held[i] == token) {
                if (!holds) {
                    _held[i] = _held[_held.length - 1];
                    _held.pop();
                }
                return;
            }
        }
        if (holds) _held.push(token);
    }

    function _setLimits(Limits calldata l) private {
        if (
            l.perTrade < LEAST_TRADE || l.perTrade > l.daily || l.slippageBps == 0 || l.slippageBps > MAX_SLIPPAGE_BPS
                || l.monthlyLossBps == 0 || l.monthlyLossBps > 10_000
        ) revert BadLimits();
        _limits = l;
        emit LimitsSet(l.perTrade, l.daily, l.slippageBps, l.monthlyLossBps);
    }

    function _today() private view returns (uint32) {
        return uint32(block.timestamp / 1 days);
    }

    function _thisMonth() private view returns (uint32) {
        return uint32(block.timestamp / 30 days);
    }
}
