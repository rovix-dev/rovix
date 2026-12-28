// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IRovixProtocol, IRovixReserve, IRovixStocks, Payment} from "./Interfaces.sol";

/// @title RovixAccount
/// @notice One balance for AI agents. The owner funds it and sets limits. Agents spend
///         inside those limits, on payments they sign and on AI models.
///
///         Three parties touch this contract and none can do another's job:
///         - The owner holds every permission: limits, payees, stocks, withdrawal, freeze.
///         - An agent can only sign payments that fit the limits on this contract.
///         - Rovix can submit what an agent signed and take a capped fee. Where the owner
///           lets an agent use AI models, Rovix can also charge for that use. The charge
///           can only go to RovixRevenue, counts against the same limits, and has a daily
///           limit of its own.
///
/// @dev Deployed as a non-upgradeable minimal proxy, so the rules an owner signs
///      up to cannot be swapped out underneath them.
contract RovixAccount is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Active,
        Suspended,
        Disabled
    }

    /// @dev Limits include the fee, so an agent never spends more than the number shown.
    struct Limits {
        uint128 perPayment;
        uint128 daily;
        uint128 monthly;
        bool approvedPayeesOnly;
        /// @dev The most Rovix may charge in a day for AI models. Zero means none at all.
        uint96 modelsDaily;
    }

    struct Agent {
        address signer;
        Status status;
        bool approvedPayeesOnly;
        uint32 day;
        uint32 month;
        uint128 perPayment;
        uint128 daily;
        uint128 monthly;
        uint128 spentToday;
        uint128 spentThisMonth;
        uint128 allocation;
        uint96 modelsDaily;
        uint96 modelsToday;
        uint32 modelsDay;
    }

    /// @notice Hard ceiling on the payment fee. No role can raise it.
    uint256 public constant MAX_FEE_BPS = 150;
    /// @notice The furthest from the feed price an owner can let a stock be sold.
    uint256 public constant MAX_SLIPPAGE_BPS = 1_000;
    uint256 public constant DAY = 1 days;
    uint256 public constant MONTH = 30 days;

    bytes32 public constant PAYMENT_TYPEHASH = keccak256(
        "Payment(uint256 agentId,address payee,uint256 amount,uint256 maxFee,uint256 nonce,uint256 deadline,bytes32 ref)"
    );
    bytes32 public constant STOCK_PAYMENT_TYPEHASH = keccak256(
        "StockPayment(uint256 agentId,address payee,uint256 amount,uint256 maxFee,uint256 nonce,uint256 deadline,bytes32 ref,address stock,uint256 maxIn)"
    );
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    IRovixProtocol public immutable protocol;
    IERC20 public immutable usdc;

    address public owner;
    address public pendingOwner;
    bool public frozen;
    uint16 private _slippageBps;
    uint256 public agentCount;
    /// @notice USDC set aside for agents. The rest can be withdrawn at any time.
    uint256 public totalAllocated;

    mapping(uint256 agentId => Agent) private _agents;
    mapping(address signer => uint256 agentId) public agentIdOf;
    mapping(uint256 agentId => mapping(address payee => bool)) public isApprovedPayee;
    mapping(uint256 agentId => mapping(uint256 nonce => bool)) public nonceUsed;
    /// @notice How much of each stock an agent may still spend, in the token's own units.
    mapping(uint256 agentId => mapping(address stock => uint256)) public stockBudget;

    event AccountOpened(address indexed owner);
    event OwnershipTransferStarted(address indexed owner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event FrozenSet(bool frozen);
    event AgentCreated(uint256 indexed agentId, address indexed signer);
    event AgentSignerChanged(uint256 indexed agentId, address indexed oldSigner, address indexed newSigner);
    event AgentStatusChanged(uint256 indexed agentId, Status status);
    event LimitsChanged(
        uint256 indexed agentId, uint256 perPayment, uint256 daily, uint256 monthly, bool approvedPayeesOnly, uint256 modelsDaily
    );
    event PayeeChanged(uint256 indexed agentId, address indexed payee, bool approved);
    event AllocationChanged(uint256 indexed agentId, uint256 previous, uint256 current);
    event PaymentSettled(
        uint256 indexed agentId, address indexed payee, bytes32 indexed ref, uint256 amount, uint256 fee, uint256 nonce
    );
    /// @dev Emitted just before the PaymentSettled it paid for.
    event StockSpent(uint256 indexed agentId, address indexed stock, uint256 spent, uint256 usdc, uint256 nonce);
    event ModelsCharged(uint256 indexed agentId, uint256 amount, uint256 nonce);
    event StockBudgetSet(uint256 indexed agentId, address indexed stock, uint256 units);
    event SlippageSet(uint256 bps);
    event NonceCancelled(uint256 indexed agentId, uint256 nonce);
    event Withdrawn(address indexed to, uint256 amount);
    event CreditsIssued(uint256 amount);
    event CreditsRedeemed(uint256 amount, uint256 paidOut);

    error NotOwner();
    error AlreadyOpened();
    error ZeroAddress();
    error ZeroAmount();
    error AccountFrozen();
    error ProtocolPaused();
    error UnknownAgent();
    error AgentNotActive();
    error AgentIsDisabled();
    error SignerInUse();
    error BadSignature();
    error PaymentExpired();
    error NonceAlreadyUsed();
    error PayeeNotApproved();
    error OverPerPaymentLimit();
    error OverDailyLimit();
    error OverMonthlyLimit();
    error OverAllocation();
    error FeeTooHigh();
    error NotEnoughUnallocated();
    error UseWithdraw();
    error NotSettlement();
    error ModelsNotAllowed();
    error OverModelsLimit();
    error OverStockBudget();
    error StockSoldShort();
    error SlippageTooHigh();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(IRovixProtocol protocol_, IERC20 usdc_) {
        protocol = protocol_;
        usdc = usdc_;
        owner = address(0xdead); // The implementation itself can never be opened.
    }

    /// @dev Called by the protocol in the same transaction that deploys the proxy.
    function open(address owner_) external {
        if (owner != address(0)) revert AlreadyOpened();
        if (owner_ == address(0)) revert ZeroAddress();
        owner = owner_;
        emit AccountOpened(owner_);
        emit OwnershipTransferred(address(0), owner_);
    }

    // ------------------------------------------------------------------
    // Payments
    // ------------------------------------------------------------------

    /// @notice Settle a payment an agent signed. Every limit is checked here,
    ///         whatever any backend may have decided beforehand.
    /// @param fee Rovix's fee. The settlement contract may charge less than the
    ///        standard rate, never more. Anyone else can submit at the standard rate,
    ///        so payments keep working without the Rovix backend.
    function pay(Payment calldata p, uint256 fee, bytes calldata signature) external nonReentrant {
        Agent storage a = _agents[p.agentId];
        fee = _authorize(a, p, fee, hashPayment(p), signature);
        uint256 total = p.amount + fee;
        _count(a, total);
        _takeAllocation(a, total);
        _send(p, fee);
    }

    /// @notice Settle a signed payment by selling just enough of a stock this account holds.
    ///         The payee gets USDC. Every limit applies as it does to `pay`, and the sale
    ///         has to be close to the stock's price feed.
    function payWithStock(Payment calldata p, uint256 fee, address stock, uint256 maxIn, bytes calldata signature)
        external
        nonReentrant
    {
        Agent storage a = _agents[p.agentId];
        fee = _authorize(a, p, fee, hashStockPayment(p, stock, maxIn), signature);
        uint256 total = p.amount + fee;
        _count(a, total);
        _sellStock(p.agentId, stock, maxIn, total, p.nonce);
        _send(p, fee);
    }

    function _sellStock(uint256 agentId, address stock, uint256 maxIn, uint256 total, uint256 nonce) private {
        uint256 budget = stockBudget[agentId][stock];
        if (maxIn > budget) maxIn = budget;
        if (maxIn == 0) revert OverStockBudget();
        address desk = protocol.stocks();
        uint256 before = usdc.balanceOf(address(this));
        IERC20(stock).forceApprove(desk, maxIn);
        uint256 spent = IRovixStocks(desk).buyUsdc(stock, total, maxIn, slippageBps());
        IERC20(stock).forceApprove(desk, 0);
        // Measured, not reported.
        uint256 received = usdc.balanceOf(address(this)) - before;
        if (received < total) revert StockSoldShort();
        stockBudget[agentId][stock] = budget - spent;
        emit StockSpent(agentId, stock, spent, received, nonce);
    }

    /// @notice Charge an agent for the AI models it used. Only the settlement contract can
    ///         call this, only for agents whose owner allows it and up to the daily limit
    ///         they set for it, and the money can only go to RovixRevenue.
    function chargeModels(uint256 agentId, uint256 amount, uint256 nonce) external nonReentrant {
        if (msg.sender != protocol.settlement()) revert NotSettlement();
        if (frozen) revert AccountFrozen();
        if (protocol.paused()) revert ProtocolPaused();
        if (amount == 0) revert ZeroAmount();
        Agent storage a = _agents[agentId];
        if (a.status != Status.Active) revert AgentNotActive();
        if (a.modelsDaily == 0) revert ModelsNotAllowed();
        if (nonceUsed[agentId][nonce]) revert NonceAlreadyUsed();
        nonceUsed[agentId][nonce] = true;
        uint32 day = uint32(block.timestamp / DAY);
        uint256 used = (a.modelsDay == day ? a.modelsToday : 0) + amount;
        if (used > a.modelsDaily) revert OverModelsLimit();
        // Just checked against a uint96 limit.
        (a.modelsDay, a.modelsToday) = (day, uint96(used));
        _count(a, amount);
        _takeAllocation(a, amount);
        usdc.safeTransfer(protocol.revenue(), amount);
        emit ModelsCharged(agentId, amount, nonce);
    }

    /// @dev Everything about a signed payment except the money. Returns the fee to charge.
    function _authorize(Agent storage a, Payment calldata p, uint256 fee, bytes32 digest, bytes calldata signature)
        private
        returns (uint256)
    {
        if (frozen) revert AccountFrozen();
        if (protocol.paused()) revert ProtocolPaused();
        if (block.timestamp > p.deadline) revert PaymentExpired();
        if (p.amount == 0) revert ZeroAmount();
        if (p.payee == address(0) || p.payee == address(this)) revert ZeroAddress();

        if (a.status != Status.Active) revert AgentNotActive();
        if (nonceUsed[p.agentId][p.nonce]) revert NonceAlreadyUsed();
        if (a.approvedPayeesOnly && !isApprovedPayee[p.agentId][p.payee]) revert PayeeNotApproved();

        if (msg.sender != protocol.settlement()) fee = (p.amount * protocol.standardFeeBps()) / 10_000;
        if (fee > p.maxFee || fee * 10_000 > p.amount * MAX_FEE_BPS) revert FeeTooHigh();
        if (!SignatureChecker.isValidSignatureNow(a.signer, digest, signature)) revert BadSignature();

        nonceUsed[p.agentId][p.nonce] = true;
        return fee;
    }

    function _send(Payment calldata p, uint256 fee) private {
        usdc.safeTransfer(p.payee, p.amount);
        if (fee != 0) usdc.safeTransfer(protocol.revenue(), fee);
        emit PaymentSettled(p.agentId, p.payee, p.ref, p.amount, fee, p.nonce);
    }

    /// @dev One set of limits for everything an agent spends, whatever pays for it.
    function _count(Agent storage a, uint256 total) private {
        if (total > a.perPayment) revert OverPerPaymentLimit();

        uint32 day = uint32(block.timestamp / DAY);
        uint32 month = uint32(block.timestamp / MONTH);
        uint256 today = (a.day == day ? a.spentToday : 0) + total;
        uint256 thisMonth = (a.month == month ? a.spentThisMonth : 0) + total;
        if (today > a.daily) revert OverDailyLimit();
        if (thisMonth > a.monthly) revert OverMonthlyLimit();

        a.day = day;
        a.month = month;
        // Both totals were just checked against uint128 limits.
        a.spentToday = uint128(today);
        a.spentThisMonth = uint128(thisMonth);
    }

    function _takeAllocation(Agent storage a, uint256 total) private {
        if (total > a.allocation) revert OverAllocation();
        a.allocation -= uint128(total);
        totalAllocated -= total;
    }

    // ------------------------------------------------------------------
    // Agents: owner only
    // ------------------------------------------------------------------

    function createAgent(address signer, Limits calldata limits, uint256 allocation, address[] calldata payees)
        external
        onlyOwner
        returns (uint256 agentId)
    {
        agentId = ++agentCount;
        _claimSigner(agentId, signer);
        Agent storage a = _agents[agentId];
        a.signer = signer;
        a.status = Status.Active;
        emit AgentCreated(agentId, signer);
        _setLimits(agentId, limits);
        _setPayees(agentId, payees, true);
        if (allocation != 0) _setAllocation(agentId, allocation);
    }

    function setLimits(uint256 agentId, Limits calldata limits) external onlyOwner {
        _live(agentId);
        _setLimits(agentId, limits);
    }

    function setPayees(uint256 agentId, address[] calldata payees, bool approved) external onlyOwner {
        _live(agentId);
        _setPayees(agentId, payees, approved);
    }

    /// @notice Set how much USDC an agent has left to spend.
    function setAllocation(uint256 agentId, uint256 allocation) external onlyOwner {
        _live(agentId);
        _setAllocation(agentId, allocation);
    }

    function moveAllocation(uint256 fromId, uint256 toId, uint256 amount) external onlyOwner {
        Agent storage from = _live(fromId);
        Agent storage to = _live(toId);
        if (amount > from.allocation) revert OverAllocation();
        _setAllocation(fromId, from.allocation - amount);
        _setAllocation(toId, to.allocation + amount);
    }

    /// @notice Let an agent pay with a stock this account holds, up to `units` of it.
    function setStockBudget(uint256 agentId, address stock, uint256 units) external onlyOwner {
        _live(agentId);
        stockBudget[agentId][stock] = units;
        emit StockBudgetSet(agentId, stock, units);
    }

    function suspendAgent(uint256 agentId) external onlyOwner {
        _live(agentId).status = Status.Suspended;
        emit AgentStatusChanged(agentId, Status.Suspended);
    }

    function resumeAgent(uint256 agentId) external onlyOwner {
        _live(agentId).status = Status.Active;
        emit AgentStatusChanged(agentId, Status.Active);
    }

    /// @notice Close an agent for good. Its remaining allocation returns to the account.
    function disableAgent(uint256 agentId) external onlyOwner {
        Agent storage a = _live(agentId);
        _setAllocation(agentId, 0);
        a.status = Status.Disabled;
        emit AgentStatusChanged(agentId, Status.Disabled);
    }

    /// @notice Replace an agent's key. Payments signed with the old key stop working at once.
    function changeSigner(uint256 agentId, address newSigner) external onlyOwner {
        Agent storage a = _live(agentId);
        address old = a.signer;
        _claimSigner(agentId, newSigner);
        a.signer = newSigner;
        emit AgentSignerChanged(agentId, old, newSigner);
    }

    /// @notice Cancel a signed payment before it settles.
    function cancelNonce(uint256 agentId, uint256 nonce) external onlyOwner {
        if (nonceUsed[agentId][nonce]) revert NonceAlreadyUsed();
        nonceUsed[agentId][nonce] = true;
        emit NonceCancelled(agentId, nonce);
    }

    // ------------------------------------------------------------------
    // Funds: owner only. None of these depend on the protocol being live.
    // ------------------------------------------------------------------

    function withdraw(address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        _takeUnallocated(amount);
        usdc.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    /// @notice Stop every agent at once. Withdrawals still work.
    function setFrozen(bool frozen_) external onlyOwner {
        frozen = frozen_;
        emit FrozenSet(frozen_);
    }

    /// @notice Take out a stock, or any other token held here.
    function withdrawToken(IERC20 token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (token == usdc) revert UseWithdraw();
        if (to == address(0)) revert ZeroAddress();
        token.safeTransfer(to, amount);
    }

    /// @notice How far from its feed price a stock may be sold.
    function setSlippage(uint16 bps) external onlyOwner {
        if (bps == 0 || bps > MAX_SLIPPAGE_BPS) revert SlippageTooHigh();
        _slippageBps = bps;
        emit SlippageSet(bps);
    }

    // ------------------------------------------------------------------
    // Credits: owner only
    // ------------------------------------------------------------------

    function buyCredits(uint256 amount) external onlyOwner nonReentrant {
        _takeUnallocated(amount);
        address reserve = protocol.reserve();
        usdc.forceApprove(reserve, amount);
        IRovixReserve(reserve).issue(amount);
        emit CreditsIssued(amount);
    }

    function redeemCredits(uint256 amount) external onlyOwner nonReentrant {
        uint256 paidOut = IRovixReserve(protocol.reserve()).redeem(amount);
        emit CreditsRedeemed(amount, paidOut);
    }

    /// @notice Give an agent credits. They are tied to the agent's current key.
    function allocateCredits(uint256 agentId, uint256 amount) external onlyOwner {
        IRovixReserve(protocol.reserve()).allocate(_live(agentId).signer, amount);
    }

    /// @notice Start taking credits back from a key. They free up after the reserve's
    ///         notice period, so providers can collect what they are already owed.
    function requestCreditRelease(address signer, uint256 amount) external onlyOwner {
        IRovixReserve(protocol.reserve()).requestRelease(signer, amount);
    }

    function completeCreditRelease(address signer) external onlyOwner {
        IRovixReserve(protocol.reserve()).completeRelease(signer);
    }

    // ------------------------------------------------------------------
    // Ownership
    // ------------------------------------------------------------------

    function transferOwnership(address newOwner) external onlyOwner {
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    /// @notice Run several owner actions in one transaction.
    function multicall(bytes[] calldata calls) external onlyOwner {
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory result) = address(this).delegatecall(calls[i]);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(result, 0x20), mload(result))
                }
            }
        }
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function getAgent(uint256 agentId) external view returns (Agent memory) {
        return _agents[agentId];
    }

    /// @notice 3% until the owner sets something else.
    function slippageBps() public view returns (uint256) {
        return _slippageBps == 0 ? 300 : _slippageBps;
    }

    function unallocated() public view returns (uint256) {
        return usdc.balanceOf(address(this)) - totalAllocated;
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Rovix Account"), keccak256("1"), block.chainid, address(this))
        );
    }

    function hashPayment(Payment calldata p) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(PAYMENT_TYPEHASH, p.agentId, p.payee, p.amount, p.maxFee, p.nonce, p.deadline, p.ref)
        );
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    function hashStockPayment(Payment calldata p, address stock, uint256 maxIn) public view returns (bytes32) {
        bytes memory start = abi.encode(STOCK_PAYMENT_TYPEHASH, p.agentId, p.payee, p.amount, p.maxFee, p.nonce);
        bytes32 structHash = keccak256(bytes.concat(start, abi.encode(p.deadline, p.ref, stock, maxIn)));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _live(uint256 agentId) private view returns (Agent storage a) {
        a = _agents[agentId];
        if (a.status == Status.None) revert UnknownAgent();
        if (a.status == Status.Disabled) revert AgentIsDisabled();
    }

    /// @dev A key belongs to one agent for the life of the account, so an old key can
    ///      never come back under a different agent.
    function _claimSigner(uint256 agentId, address signer) private {
        if (signer == address(0)) revert ZeroAddress();
        if (agentIdOf[signer] != 0) revert SignerInUse();
        agentIdOf[signer] = agentId;
    }

    function _setLimits(uint256 agentId, Limits calldata l) private {
        Agent storage a = _agents[agentId];
        a.perPayment = l.perPayment;
        a.daily = l.daily;
        a.monthly = l.monthly;
        a.approvedPayeesOnly = l.approvedPayeesOnly;
        a.modelsDaily = l.modelsDaily;
        emit LimitsChanged(agentId, l.perPayment, l.daily, l.monthly, l.approvedPayeesOnly, l.modelsDaily);
    }

    function _setPayees(uint256 agentId, address[] calldata payees, bool approved) private {
        for (uint256 i; i < payees.length; ++i) {
            if (payees[i] == address(0)) revert ZeroAddress();
            isApprovedPayee[agentId][payees[i]] = approved;
            emit PayeeChanged(agentId, payees[i], approved);
        }
    }

    function _setAllocation(uint256 agentId, uint256 next) private {
        Agent storage a = _agents[agentId];
        uint256 previous = a.allocation;
        if (next > previous && next - previous > unallocated()) revert NotEnoughUnallocated();
        totalAllocated = totalAllocated - previous + next;
        // Bounded by the USDC this contract holds.
        a.allocation = uint128(next);
        emit AllocationChanged(agentId, previous, next);
    }

    function _takeUnallocated(uint256 amount) private view {
        if (amount == 0) revert ZeroAmount();
        if (amount > unallocated()) revert NotEnoughUnallocated();
    }
}
