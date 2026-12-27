// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IRovixProtocol} from "./Interfaces.sol";

interface IOperators {
    function isOperator(address who) external view returns (bool);
}

/// @title RovixEarn
/// @notice Lends an owner's USDC through one vault, and lets what it earns pay for the AI
///         models their agents use.
///
///         - The owner can take everything out at any time. Nobody can pause that.
///         - Rovix can charge for AI use, but only up to what has been earned. A charge that
///           would leave less than the owner put in is refused here, by the contract.
///         - A charge can only go to RovixRevenue.
///
///         The vault can lose money if its borrowers fail. This contract cannot prevent that,
///         and then nothing has been earned and nothing can be charged.
/// @dev No admin, no upgrades, one fixed vault. Holds vault shares and never idle USDC.
contract RovixEarn is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    struct Position {
        uint256 shares;
        /// @dev What the owner put in and has not taken out. Charges never reach it.
        uint256 deposited;
        /// @dev Set by the owner to stop paying for AI from here.
        bool closedToAi;
    }

    struct Charge {
        address owner;
        uint256 amount;
        bytes32 ref;
    }

    IRovixProtocol public immutable protocol;
    IERC20 public immutable usdc;
    IERC4626 public immutable vault;

    mapping(address owner => Position) public positions;
    mapping(bytes32 ref => bool) public charged;

    event Deposited(address indexed owner, uint256 amount, uint256 shares);
    event Withdrawn(address indexed owner, address indexed to, uint256 amount, uint256 shares);
    event SharesTaken(address indexed owner, address indexed to, uint256 shares);
    event AiSet(address indexed owner, bool allowed);
    event EarningsCharged(address indexed owner, bytes32 indexed ref, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error WrongVault();
    error Paused();
    error NotOperator();
    error AlreadyCharged();
    error AiNotAllowed();
    error NotEarned();
    error MoreThanYouHave();

    constructor(IRovixProtocol protocol_, IERC4626 vault_) {
        protocol = protocol_;
        vault = vault_;
        usdc = IERC20(protocol_.usdc());
        if (vault_.asset() != address(usdc)) revert WrongVault();
    }

    // ------------------------------------------------------------------
    // The owner
    // ------------------------------------------------------------------

    function deposit(uint256 amount) external nonReentrant returns (uint256 shares) {
        if (protocol.paused()) revert Paused();
        if (amount == 0) revert ZeroAmount();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        usdc.forceApprove(address(vault), amount);
        uint256 before = vault.balanceOf(address(this));
        vault.deposit(amount, address(this));
        // Measured, not reported.
        shares = vault.balanceOf(address(this)) - before;
        if (shares == 0) revert ZeroAmount();
        Position storage p = positions[msg.sender];
        p.shares += shares;
        p.deposited += amount;
        emit Deposited(msg.sender, amount, shares);
    }

    /// @notice Take out an amount. It comes from what you put in first, so earnings are the
    ///         last to go.
    function withdraw(uint256 amount, address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        Position storage p = positions[msg.sender];
        uint256 shares = _redeemExact(p, amount, to);
        p.deposited = amount < p.deposited ? p.deposited - amount : 0;
        emit Withdrawn(msg.sender, to, amount, shares);
    }

    /// @notice Take out everything, earnings included.
    function withdrawAll(address to) external nonReentrant returns (uint256 amount) {
        if (to == address(0)) revert ZeroAddress();
        Position storage p = positions[msg.sender];
        uint256 shares = p.shares;
        if (shares == 0) revert ZeroAmount();
        (p.shares, p.deposited) = (0, 0);
        amount = vault.redeem(shares, to, address(this));
        emit Withdrawn(msg.sender, to, amount, shares);
    }

    /// @notice Leave with the vault shares themselves. For a day when the vault is short of
    ///         USDC to pay out: the shares stay yours and can be redeemed at the vault later.
    function takeShares(address to) external nonReentrant returns (uint256 shares) {
        if (to == address(0)) revert ZeroAddress();
        Position storage p = positions[msg.sender];
        shares = p.shares;
        if (shares == 0) revert ZeroAmount();
        (p.shares, p.deposited) = (0, 0);
        IERC20(address(vault)).safeTransfer(to, shares);
        emit SharesTaken(msg.sender, to, shares);
    }

    /// @notice Choose whether earnings pay for your agents' AI use. They do until you say no.
    function setAi(bool allowed) external {
        positions[msg.sender].closedToAi = !allowed;
        emit AiSet(msg.sender, allowed);
    }

    // ------------------------------------------------------------------
    // Rovix
    // ------------------------------------------------------------------

    /// @notice Pay for AI use out of earnings. All of these go through or none do.
    function charge(Charge[] calldata items) external nonReentrant {
        if (!IOperators(protocol.settlement()).isOperator(msg.sender)) revert NotOperator();
        if (protocol.paused()) revert Paused();
        address revenue = protocol.revenue();
        for (uint256 i; i < items.length; ++i) {
            Charge calldata c = items[i];
            if (c.amount == 0) revert ZeroAmount();
            if (charged[c.ref]) revert AlreadyCharged();
            charged[c.ref] = true;
            Position storage p = positions[c.owner];
            if (p.closedToAi) revert AiNotAllowed();
            if (c.amount > earned(c.owner)) revert NotEarned();
            _redeemExact(p, c.amount, revenue);
            // Checked again on what is left, so rounding can never reach the deposit.
            if (vault.previewRedeem(p.shares) < p.deposited) revert NotEarned();
            emit EarningsCharged(c.owner, c.ref, c.amount);
        }
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// @notice What a position is worth now, in USDC.
    function worth(address owner) public view returns (uint256) {
        return vault.previewRedeem(positions[owner].shares);
    }

    /// @notice Worth above what was put in. Zero if the vault has lost money.
    function earned(address owner) public view returns (uint256) {
        (uint256 now_, uint256 put) = (worth(owner), positions[owner].deposited);
        return now_ > put ? now_ - put : 0;
    }

    function _redeemExact(Position storage p, uint256 amount, address to) private returns (uint256 shares) {
        uint256 before = vault.balanceOf(address(this));
        vault.withdraw(amount, to, address(this));
        shares = before - vault.balanceOf(address(this));
        if (shares > p.shares) revert MoreThanYouHave();
        p.shares -= shares;
    }
}
