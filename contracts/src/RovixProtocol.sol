// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IOwned, IRovixProtocol, Stock} from "./Interfaces.sol";
import {RovixAccount} from "./RovixAccount.sol";
import {RovixReserve} from "./RovixReserve.sol";
import {RovixRevenue} from "./RovixRevenue.sol";
import {RovixSettlement} from "./RovixSettlement.sol";
import {RovixStocks} from "./RovixStocks.sol";

/// @title RovixProtocol
/// @notice Opens accounts and points at the other contracts. One address to configure.
///
///         What the admin can do: name settlement operators, set the fee up to 1.5%,
///         pause payments, and manage collected fees in RovixRevenue. A new operator only
///         starts after two days in the open, because an operator can charge agents for AI
///         use, up to the daily limit each owner sets. Removing one works at once.
///         What the admin cannot do: move, freeze or withdraw anyone's funds, change
///         an agent's limits, raise the fee above 1.5%, or block a withdrawal.
contract RovixProtocol is Ownable2Step, IRovixProtocol {
    uint16 public constant MAX_FEE_BPS = 150;
    uint256 public constant version = 3;
    /// @notice How long a new operator is announced before it can start, and how long it then has to.
    uint256 public constant OPERATOR_DELAY = 2 days;
    uint256 public constant OPERATOR_WINDOW = 14 days;

    address public immutable usdc;
    address public immutable accountImplementation;
    address public immutable settlement;
    address public immutable reserve;
    address public immutable revenue;
    address public immutable stocks;
    uint256 public immutable deployedAt;

    uint16 public standardFeeBps = MAX_FEE_BPS;
    bool public paused;

    /// @notice When an announced operator may start. Zero if it is not waiting.
    mapping(address operator => uint256) public operatorReadyAt;
    mapping(address => bool) public isAccount;
    mapping(address owner => address[]) private _opened;

    event AccountCreated(address indexed owner, address indexed account);
    event StandardFeeSet(uint16 bps);
    event PausedSet(bool paused);
    event OperatorAnnounced(address indexed operator, uint256 readyAt);

    error ZeroAddress();
    error FeeTooHigh();
    error NotReady();

    constructor(address usdc_, address admin, address operator, Stock[] memory list) Ownable(admin) {
        if (usdc_.code.length == 0) revert ZeroAddress();
        usdc = usdc_;
        deployedAt = block.number;
        accountImplementation = address(new RovixAccount(this, IERC20(usdc_)));
        reserve = address(new RovixReserve(this, IERC20(usdc_)));
        revenue = address(new RovixRevenue(IOwned(address(this)), IERC20(usdc_)));
        stocks = address(new RovixStocks(IERC20(usdc_), list));
        RovixSettlement s = new RovixSettlement(this);
        settlement = address(s);
        if (operator != address(0)) s.setOperator(operator, true);
    }

    /// @notice Open an account owned by the caller. The address depends only on the
    ///         owner and how many they already have, so it is known in advance.
    function createAccount() external returns (address account) {
        bytes32 salt = _salt(msg.sender, _opened[msg.sender].length);
        account = Clones.cloneDeterministic(accountImplementation, salt);
        isAccount[account] = true;
        _opened[msg.sender].push(account);
        RovixAccount(account).open(msg.sender);
        emit AccountCreated(msg.sender, account);
    }

    /// @notice Accounts this address opened. Check `owner()` on each for current control.
    function accountsOpenedBy(address owner_) external view returns (address[] memory) {
        return _opened[owner_];
    }

    function nextAccountAddress(address owner_) external view returns (address) {
        return Clones.predictDeterministicAddress(accountImplementation, _salt(owner_, _opened[owner_].length));
    }

    /// @notice Announce an operator. Anyone watching has two days to react before it can start.
    function announceOperator(address operator) external onlyOwner {
        if (operator == address(0)) revert ZeroAddress();
        operatorReadyAt[operator] = block.timestamp + OPERATOR_DELAY;
        emit OperatorAnnounced(operator, block.timestamp + OPERATOR_DELAY);
    }

    function startOperator(address operator) external onlyOwner {
        uint256 at = operatorReadyAt[operator];
        if (at == 0 || block.timestamp < at || block.timestamp > at + OPERATOR_WINDOW) revert NotReady();
        delete operatorReadyAt[operator];
        RovixSettlement(settlement).setOperator(operator, true);
    }

    /// @notice Stop an operator, or withdraw an announcement. At once.
    function removeOperator(address operator) external onlyOwner {
        delete operatorReadyAt[operator];
        RovixSettlement(settlement).setOperator(operator, false);
    }

    function setStandardFee(uint16 bps) external onlyOwner {
        if (bps > MAX_FEE_BPS) revert FeeTooHigh();
        standardFeeBps = bps;
        emit StandardFeeSet(bps);
    }

    /// @notice Stop payments and credit claims in an emergency. Withdrawals and credit
    ///         redemption keep working.
    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    /// @dev A protocol without an admin could never be unpaused.
    function renounceOwnership() public pure override {
        revert ZeroAddress();
    }

    function _salt(address owner_, uint256 index) private pure returns (bytes32) {
        return keccak256(abi.encode(owner_, index));
    }
}
