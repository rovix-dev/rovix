// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IOwned} from "./Interfaces.sol";

/// @title RovixRevenue
/// @notice Receives fees that were actually collected and splits what is left after
///         recorded deductions: 80% for buyback and burn, 20% for liquidity.
/// @dev The split is fixed. A share waits here until its destination is set.
contract RovixRevenue is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    uint256 public constant BUYBACK_BPS = 8_000;

    IOwned public immutable protocol;
    IERC20 public immutable usdc;

    uint256 public buybackShare;
    uint256 public liquidityShare;
    uint256 public totalDeducted;
    uint256 public totalToBuyback;
    uint256 public totalToLiquidity;
    address public buyback;
    address public liquidity;

    event Split(uint256 net, uint256 toBuyback, uint256 toLiquidity);
    event Deducted(address indexed to, uint256 amount, string reason);
    event DestinationSet(bytes32 indexed share, address destination);
    event ShareSent(bytes32 indexed share, address indexed to, uint256 amount);

    error NotAdmin();
    error AlreadySet();
    error ZeroAddress();
    error NotEnoughUnsplit();
    error ReasonRequired();

    modifier onlyAdmin() {
        if (msg.sender != protocol.owner()) revert NotAdmin();
        _;
    }

    constructor(IOwned protocol_, IERC20 usdc_) {
        protocol = protocol_;
        usdc = usdc_;
    }

    function unsplit() public view returns (uint256) {
        return usdc.balanceOf(address(this)) - buybackShare - liquidityShare;
    }

    /// @notice Pay a named cost before the split. Money already split cannot be touched.
    function deduct(address to, uint256 amount, string calldata reason) external onlyAdmin nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (bytes(reason).length == 0) revert ReasonRequired();
        if (amount > unsplit()) revert NotEnoughUnsplit();
        totalDeducted += amount;
        usdc.safeTransfer(to, amount);
        emit Deducted(to, amount, reason);
    }

    /// @notice Admin only, so recorded costs can be taken before net revenue is split.
    function split() external onlyAdmin {
        uint256 net = unsplit();
        uint256 toBuyback = (net * BUYBACK_BPS) / 10_000;
        buybackShare += toBuyback;
        liquidityShare += net - toBuyback;
        emit Split(net, toBuyback, net - toBuyback);
    }

    /// @notice Each destination is set once, when $TOKEN exists, and then fixed.
    function setBuyback(address to) external onlyAdmin {
        if (to == address(0)) revert ZeroAddress();
        if (buyback != address(0)) revert AlreadySet();
        buyback = to;
        emit DestinationSet("buyback", to);
    }

    function setLiquidity(address to) external onlyAdmin {
        if (to == address(0)) revert ZeroAddress();
        if (liquidity != address(0)) revert AlreadySet();
        liquidity = to;
        emit DestinationSet("liquidity", to);
    }

    /// @notice Anyone can forward the shares once destinations are set.
    function sendShares() external nonReentrant {
        uint256 b = buybackShare;
        if (buyback != address(0) && b != 0) {
            buybackShare = 0;
            totalToBuyback += b;
            usdc.safeTransfer(buyback, b);
            emit ShareSent("buyback", buyback, b);
        }
        uint256 l = liquidityShare;
        if (liquidity != address(0) && l != 0) {
            liquidityShare = 0;
            totalToLiquidity += l;
            usdc.safeTransfer(liquidity, l);
            emit ShareSent("liquidity", liquidity, l);
        }
    }
}
