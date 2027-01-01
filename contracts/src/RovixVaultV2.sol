// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IRovixProtocol} from "./Interfaces.sol";
import {RovixAccount} from "./RovixAccount.sol";
import {SharePayment, SharesPaid} from "./SharesInterfaces.sol";
import {IRovixSharesV2} from "./SharesInterfacesV2.sol";

/// @title RovixVaultV2
/// @notice Holds the tokenized stocks behind one Rovix account, so its agents can pay with
///         them. A bill is paid in the stock itself where the payee takes it, or in USDC by
///         selling just enough.
///
///         The account stays in charge. Who owns this, which agents are active, their keys,
///         payees and dollar limits are all read from it at the moment of each payment. What
///         an agent spends here counts together with what the account says it has spent.
///         On top of that, each agent can only use the stocks its owner lets it, up to a
///         number of shares.
///
///         An owner can also draw a line under a stock, in dollars. Agents then spend only what
///         the stock is worth above it: its gains. Below the line they stop until it is back.
///         The line limits what agents spend. It does not stop a stock from losing value.
/// @dev A non-upgradeable minimal proxy, one for each account.
contract RovixVaultV2 is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    struct Spent {
        uint32 day;
        uint32 month;
        uint96 today;
        uint96 thisMonth;
    }

    struct Line {
        /// @dev What is kept for the owner, in USDC units.
        uint128 keep;
        /// @dev How much of the stock was here when the line was last brought up to date. More
        ///      than this now is stock that was added, which is not a gain.
        uint88 held;
        /// @dev When it was drawn. Zero means there is none.
        uint40 since;
    }

    uint256 public constant MAX_FEE_BPS = 150;
    /// @notice The furthest from the feed price an owner can let a stock be sold.
    uint256 public constant MAX_SLIPPAGE_BPS = 1_000;

    bytes32 public constant SHARE_PAYMENT_TYPEHASH = keccak256(
        "SharePayment(uint256 agentId,address payee,uint256 amount,uint256 maxFee,uint256 nonce,uint256 deadline,bytes32 ref,address stock,uint256 maxIn,bool inStock)"
    );
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    IRovixSharesV2 public immutable hub;
    IRovixProtocol public immutable protocol;
    IERC20 public immutable usdc;

    RovixAccount public account;
    uint16 private _slippageBps;

    /// @notice How much of each stock an agent may still use, in the token's own units.
    mapping(uint256 agentId => mapping(address stock => uint256)) public budget;
    mapping(uint256 agentId => mapping(uint256 nonce => bool)) public nonceUsed;
    mapping(uint256 agentId => Spent) public spent;
    /// @notice AI use paid from here, one running total for each day.
    mapping(uint256 agentId => mapping(uint256 day => uint256)) public modelsOn;

    mapping(address stock => Line) public line;

    event BudgetSet(uint256 indexed agentId, address indexed stock, uint256 units);
    event SlippageSet(uint256 bps);
    event NonceCancelled(uint256 indexed agentId, uint256 nonce);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);

    error AlreadyOpened();
    error NotOwner();
    error ZeroAddress();
    error ZeroAmount();
    error AccountFrozen();
    error ProtocolPaused();
    error AgentNotActive();
    error BadSignature();
    error PaymentExpired();
    error NonceAlreadyUsed();
    error PayeeNotApproved();
    error OverPerPaymentLimit();
    error OverDailyLimit();
    error OverMonthlyLimit();
    error FeeTooHigh();
    error OverStockBudget();
    error StockSoldShort();
    error SlippageTooHigh();
    error NotAllowed();
    error TransferFailed();
    error LengthMismatch();
    error ModelsNotAllowed();
    error OverModelsLimit();
    error BelowLine();
    error TooLarge();

    modifier onlyOwner() {
        if (msg.sender != account.owner()) revert NotOwner();
        _;
    }

    constructor(IRovixSharesV2 hub_, IRovixProtocol protocol_) {
        hub = hub_;
        protocol = protocol_;
        usdc = IERC20(protocol_.usdc());
        account = RovixAccount(address(0xdead)); // The implementation itself can never be opened.
    }

    /// @dev Called by the hub in the same transaction that deploys the proxy.
    function open(RovixAccount account_) external {
        if (address(account) != address(0)) revert AlreadyOpened();
        account = account_;
    }

    /// @notice Coins paired with ETH pay their creators in ETH.
    receive() external payable {}

    // ------------------------------------------------------------------
    // Payments
    // ------------------------------------------------------------------

    /// @notice Settle a payment an agent signed. `amount` and `fee` are dollars, in USDC units.
    /// @param fee The hub may charge less than the standard rate, never more. Anyone else can
    ///        submit at the standard rate, so payments keep working without Rovix.
    function pay(SharePayment calldata p, uint256 fee, bytes calldata signature) external nonReentrant {
        fee = _authorize(p, fee, signature);
        uint256 left = budget[p.agentId][p.stock];
        uint256 most = p.maxIn < left ? p.maxIn : left;
        if (most == 0) revert OverStockBudget();

        _countAdded(p.stock);
        (uint256 units, uint256 feeUnits) = p.inStock ? _giveStock(p, fee, most) : (_sellFor(p, fee, most), 0);

        _holdLine(p.stock);

        budget[p.agentId][p.stock] = left - units;
        hub.record(
            p.agentId,
            p.payee,
            SharesPaid({
                ref: p.ref, amount: p.amount, fee: fee, stock: p.stock, units: units, feeUnits: feeUnits, inStock: p.inStock, nonce: p.nonce
            })
        );
    }

    /// @dev The payee gets shares worth the bill at the feed's price.
    function _giveStock(SharePayment calldata p, uint256 fee, uint256 most) private returns (uint256 units, uint256 feeUnits) {
        uint256 toPayee = hub.unitsFor(p.stock, p.amount);
        if (fee != 0) feeUnits = hub.unitsFor(p.stock, fee);
        units = toPayee + feeUnits;
        if (units > most) revert OverStockBudget();
        IERC20(p.stock).safeTransfer(p.payee, toPayee);
        if (feeUnits != 0) IERC20(p.stock).safeTransfer(address(hub), feeUnits);
    }

    /// @dev The payee gets USDC, raised by selling just enough.
    function _sellFor(SharePayment calldata p, uint256 fee, uint256 most) private returns (uint256 units) {
        units = _sell(p.stock, p.amount + fee, most);
        usdc.safeTransfer(p.payee, p.amount);
        if (fee != 0) usdc.safeTransfer(protocol.revenue(), fee);
    }

    /// @dev Raises exactly `total` USDC close to the feed's price. Returns what it took.
    function _sell(address stock, uint256 total, uint256 most) private returns (uint256 units) {
        uint256 usdcBefore = usdc.balanceOf(address(this));
        uint256 stockBefore = IERC20(stock).balanceOf(address(this));
        IERC20(stock).forceApprove(address(hub), most);
        hub.buyUsdc(stock, total, most, slippageBps());
        IERC20(stock).forceApprove(address(hub), 0);
        // Measured, not reported.
        if (usdc.balanceOf(address(this)) - usdcBefore < total) revert StockSoldShort();
        units = stockBefore - IERC20(stock).balanceOf(address(this));
    }

    /// @notice Charge an agent for the AI models it used, from a stock its owner lets it use.
    ///         Only the hub can call this, only for agents allowed to use AI, and only up to the
    ///         daily AI limit set on the account, counting what the account paid. The money can
    ///         only go to RovixRevenue.
    function chargeModels(uint256 agentId, address stock, uint256 amount, uint256 nonce) external nonReentrant {
        if (msg.sender != address(hub)) revert NotAllowed();
        if (amount == 0) revert ZeroAmount();
        RovixAccount.Agent memory a = _active(agentId, nonce);
        if (a.modelsDaily == 0) revert ModelsNotAllowed();
        uint256 day = block.timestamp / 1 days;
        uint256 used = modelsOn[agentId][day] + amount;
        if (used + (a.modelsDay == day ? a.modelsToday : 0) > a.modelsDaily) revert OverModelsLimit();
        modelsOn[agentId][day] = used;
        _count(a, agentId, amount);

        uint256 left = budget[agentId][stock];
        if (left == 0) revert OverStockBudget();
        _countAdded(stock);
        uint256 units = _sell(stock, amount, left);
        _holdLine(stock);
        budget[agentId][stock] = left - units;
        usdc.safeTransfer(protocol.revenue(), amount);
        hub.recordModels(agentId, stock, amount, units, nonce);
    }

    /// @dev The agent, if it may spend right now. Uses up the nonce.
    function _active(uint256 agentId, uint256 nonce) private returns (RovixAccount.Agent memory a) {
        RovixAccount acct = account;
        if (acct.frozen()) revert AccountFrozen();
        if (protocol.paused()) revert ProtocolPaused();
        a = acct.getAgent(agentId);
        if (a.status != RovixAccount.Status.Active) revert AgentNotActive();
        if (nonceUsed[agentId][nonce]) revert NonceAlreadyUsed();
        nonceUsed[agentId][nonce] = true;
    }

    /// @dev Every rule the account keeps for USDC, kept here for stocks.
    function _authorize(SharePayment calldata p, uint256 fee, bytes calldata signature) private returns (uint256) {
        if (block.timestamp > p.deadline) revert PaymentExpired();
        if (p.amount == 0) revert ZeroAmount();
        if (p.payee == address(0) || p.payee == address(this) || p.payee == address(account)) revert ZeroAddress();

        RovixAccount.Agent memory a = _active(p.agentId, p.nonce);
        if (a.approvedPayeesOnly && !account.isApprovedPayee(p.agentId, p.payee)) revert PayeeNotApproved();

        if (msg.sender != address(hub)) fee = (p.amount * protocol.standardFeeBps()) / 10_000;
        if (fee > p.maxFee || fee * 10_000 > p.amount * MAX_FEE_BPS) revert FeeTooHigh();
        if (!SignatureChecker.isValidSignatureNow(a.signer, hashPayment(p), signature)) revert BadSignature();

        _count(a, p.agentId, p.amount + fee);
        return fee;
    }

    function _count(RovixAccount.Agent memory a, uint256 agentId, uint256 total) private {
        if (total > a.perPayment) revert OverPerPaymentLimit();
        uint32 day = uint32(block.timestamp / 1 days);
        uint32 month = uint32(block.timestamp / 30 days);
        Spent memory s = spent[agentId];
        uint256 today = (s.day == day ? s.today : 0) + total;
        uint256 thisMonth = (s.month == month ? s.thisMonth : 0) + total;
        if (today + (a.day == day ? a.spentToday : 0) > a.daily) revert OverDailyLimit();
        if (thisMonth + (a.month == month ? a.spentThisMonth : 0) > a.monthly) revert OverMonthlyLimit();
        if (thisMonth > type(uint96).max || today > type(uint96).max) revert OverMonthlyLimit();
        spent[agentId] = Spent(day, month, uint96(today), uint96(thisMonth));
    }

    // ------------------------------------------------------------------
    // The line
    // ------------------------------------------------------------------

    /// @notice Count stock that was added since the last time, at its price now, so it is never
    ///         taken for a gain. Anyone can call this, and each payment does it first.
    function countAdded(address stock) external nonReentrant {
        _countAdded(stock);
    }

    function _countAdded(address stock) private {
        Line memory l = line[stock];
        if (l.since == 0) return;
        uint256 here = IERC20(stock).balanceOf(address(this));
        if (here <= l.held) return;
        _setLine(stock, l.keep + _worthUp(stock, here - l.held), here, l.since);
    }

    /// @dev After an agent spent: what is left has to be worth the line, at the feed's price.
    function _holdLine(address stock) private {
        Line memory l = line[stock];
        if (l.since == 0) return;
        uint256 here = IERC20(stock).balanceOf(address(this));
        if (hub.worth(stock, here) < l.keep) revert BelowLine();
        _setLine(stock, l.keep, here, l.since);
    }

    function _setLine(address stock, uint256 keep, uint256 held, uint256 since) private {
        if (keep > type(uint128).max || held > type(uint88).max) revert TooLarge();
        line[stock] = Line(uint128(keep), uint88(held), uint40(since));
    }

    /// @dev Rounded up, in the owner's favour.
    function _worthUp(address stock, uint256 units) private view returns (uint256) {
        return hub.worth(stock, units) + 1;
    }

    // ------------------------------------------------------------------
    // Owner only
    // ------------------------------------------------------------------

    /// @notice Let an agent pay with some stocks held here, each up to a number of units.
    /// @dev The hub calls this once, when an owner opens the vault through it.
    function setBudgets(uint256 agentId, address[] calldata stocks, uint256[] calldata units) external {
        if (msg.sender != address(hub) && msg.sender != account.owner()) revert NotOwner();
        if (stocks.length != units.length) revert LengthMismatch();
        for (uint256 i; i < stocks.length; ++i) {
            budget[agentId][stocks[i]] = units[i];
            emit BudgetSet(agentId, stocks[i], units[i]);
        }
    }

    /// @notice Keep this many dollars of a stock, and let agents spend only what it is worth above
    ///         that. Everything here now is counted in. Zero takes the line away.
    function setLine(address stock, uint256 keep) external onlyOwner nonReentrant {
        if (keep == 0) delete line[stock];
        else _setLine(stock, keep, IERC20(stock).balanceOf(address(this)), block.timestamp);
        hub.recordLine(stock, keep);
    }

    /// @notice Take out anything held here. The zero address is ETH. Always possible, whatever
    ///         state Rovix is in.
    function withdraw(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            uint256 before = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransfer(to, amount);
            // Taking out half lowers the line by half. No price is needed, so nothing can block this.
            Line memory l = line[token];
            if (l.since != 0 && before != 0) {
                uint256 here = IERC20(token).balanceOf(address(this));
                if (here < before) {
                    line[token].keep = uint128(Math.mulDiv(l.keep, here, before, Math.Rounding.Ceil));
                    line[token].held = uint88(Math.mulDiv(l.held, here, before));
                }
            }
        }
        emit Withdrawn(token, to, amount);
    }

    /// @notice Act as the vault elsewhere, for rights that were given to this address, such as
    ///         passing on the creator fees of a coin. The hub is out of reach, because it takes
    ///         a vault's word for what was paid.
    function act(address target, uint256 value, bytes calldata data)
        external
        onlyOwner
        nonReentrant
        returns (bytes memory result)
    {
        if (target == address(hub) || target == address(this) || target.code.length == 0) revert NotAllowed();
        bool ok;
        (ok, result) = target.call{value: value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 0x20), mload(result))
            }
        }
    }

    /// @notice Cancel a signed payment before it settles.
    function cancelNonce(uint256 agentId, uint256 nonce) external onlyOwner {
        if (nonceUsed[agentId][nonce]) revert NonceAlreadyUsed();
        nonceUsed[agentId][nonce] = true;
        emit NonceCancelled(agentId, nonce);
    }

    /// @notice How far from its feed price a stock may be sold.
    function setSlippage(uint16 bps) external onlyOwner {
        if (bps == 0 || bps > MAX_SLIPPAGE_BPS) revert SlippageTooHigh();
        _slippageBps = bps;
        emit SlippageSet(bps);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function owner() external view returns (address) {
        return account.owner();
    }

    /// @notice A stock's line as it stands now, with anything added since counted in.
    /// @return keep What is kept for the owner, in USDC units.
    /// @return worth What all of it here is worth. Agents can spend the part above `keep`.
    /// @return added How much of the stock has not been counted in on the chain yet.
    /// @return since When the line was drawn, or zero where there is none.
    function gains(address stock) external view returns (uint256 keep, uint256 worth, uint256 added, uint256 since) {
        Line memory l = line[stock];
        uint256 here = IERC20(stock).balanceOf(address(this));
        worth = hub.worth(stock, here);
        since = l.since;
        if (since != 0) {
            keep = l.keep;
            if (here > l.held) {
                added = here - l.held;
                keep += _worthUp(stock, added);
            }
        }
    }

    /// @notice 3% until the owner sets something else.
    function slippageBps() public view returns (uint256) {
        return _slippageBps == 0 ? 300 : _slippageBps;
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Rovix Vault"), keccak256("1"), block.chainid, address(this))
        );
    }

    function hashPayment(SharePayment calldata p) public view returns (bytes32) {
        // Every field is a fixed 32 bytes, so the struct encodes to exactly what EIP-712 hashes.
        return keccak256(
            abi.encodePacked("\x19\x01", domainSeparator(), keccak256(abi.encode(SHARE_PAYMENT_TYPEHASH, p)))
        );
    }
}
