// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IRovixProtocol, Voucher} from "./Interfaces.sol";

/// @title RovixReserve
/// @notice Holds the USDC behind Rovix credits, one for one. Credits are for payments
///         too small or too frequent to settle one by one: the agent signs a running
///         total per payee, and one transaction later collects thousands of them.
///
///         Moving credits to a payee takes two keys: the agent's signature and the
///         settlement contract. Neither can do it alone.
contract RovixReserve is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    struct Allocation {
        uint128 available;
        uint128 releasing;
        uint64 releaseAt;
    }

    struct Claimed {
        uint128 amount;
        uint128 fee;
    }

    uint256 public constant MAX_FEE_BPS = 150;
    uint256 public constant REDEMPTION_FEE_BPS = 200;
    /// @notice Notice period before allocated credits return to the holder.
    uint256 public constant RELEASE_DELAY = 24 hours;

    bytes32 public constant VOUCHER_TYPEHASH =
        keccak256("Voucher(address holder,address signer,address payee,uint256 amount,uint256 fee)");
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    IRovixProtocol public immutable protocol;
    IERC20 public immutable usdc;

    /// @notice Every credit in existence. Always covered by this contract's USDC.
    uint256 public totalCredits;
    mapping(address holder => uint256) public balanceOf;
    mapping(address holder => mapping(address signer => Allocation)) public allocationOf;
    mapping(address holder => mapping(address signer => mapping(address payee => Claimed))) public claimedOf;

    event Issued(address indexed holder, uint256 amount);
    event Redeemed(address indexed holder, uint256 amount, uint256 fee);
    event Allocated(address indexed holder, address indexed signer, uint256 amount);
    event ReleaseRequested(address indexed holder, address indexed signer, uint256 amount, uint256 releaseAt);
    event Released(address indexed holder, address indexed signer, uint256 amount);
    event CreditsClaimed(address indexed holder, address indexed signer, address indexed payee, uint256 amount, uint256 fee);

    error NotAnAccount();
    error NotSettlement();
    error ProtocolPaused();
    error ZeroAmount();
    error NotEnoughCredits();
    error BadSignature();
    error OverVoucher();
    error FeeTooHigh();
    error NothingToRelease();
    error ReleaseNotReady();

    modifier onlyAccount() {
        if (!protocol.isAccount(msg.sender)) revert NotAnAccount();
        _;
    }

    constructor(IRovixProtocol protocol_, IERC20 usdc_) {
        protocol = protocol_;
        usdc = usdc_;
    }

    function issue(uint256 amount) external onlyAccount nonReentrant {
        if (amount == 0) revert ZeroAmount();
        balanceOf[msg.sender] += amount;
        totalCredits += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit Issued(msg.sender, amount);
    }

    /// @notice Turn unallocated credits back into USDC, less the 2% redemption fee.
    function redeem(uint256 amount) external onlyAccount nonReentrant returns (uint256 paidOut) {
        if (amount == 0) revert ZeroAmount();
        if (amount > balanceOf[msg.sender]) revert NotEnoughCredits();
        uint256 fee = (amount * REDEMPTION_FEE_BPS) / 10_000;
        paidOut = amount - fee;
        balanceOf[msg.sender] -= amount;
        totalCredits -= amount;
        usdc.safeTransfer(msg.sender, paidOut);
        if (fee != 0) usdc.safeTransfer(protocol.revenue(), fee);
        emit Redeemed(msg.sender, amount, fee);
    }

    function allocate(address signer, uint256 amount) external onlyAccount {
        if (amount == 0) revert ZeroAmount();
        if (amount > balanceOf[msg.sender]) revert NotEnoughCredits();
        balanceOf[msg.sender] -= amount;
        allocationOf[msg.sender][signer].available += uint128(amount);
        emit Allocated(msg.sender, signer, amount);
    }

    /// @dev Credits in notice can still be claimed, so work already delivered is paid.
    ///      A second request replaces the first and restarts the clock.
    function requestRelease(address signer, uint256 amount) external onlyAccount {
        Allocation storage a = allocationOf[msg.sender][signer];
        if (amount == 0) revert ZeroAmount();
        if (amount > a.available) revert NotEnoughCredits();
        a.releasing = uint128(amount);
        a.releaseAt = uint64(block.timestamp + RELEASE_DELAY);
        emit ReleaseRequested(msg.sender, signer, amount, a.releaseAt);
    }

    function completeRelease(address signer) external onlyAccount returns (uint256 amount) {
        Allocation storage a = allocationOf[msg.sender][signer];
        if (a.releasing == 0) revert NothingToRelease();
        if (block.timestamp < a.releaseAt) revert ReleaseNotReady();
        amount = a.releasing < a.available ? a.releasing : a.available;
        a.releasing = 0;
        a.releaseAt = 0;
        a.available -= uint128(amount);
        balanceOf[msg.sender] += amount;
        emit Released(msg.sender, signer, amount);
    }

    /// @notice Pay a provider from an agent's signed running total. It may claim less
    ///         than the total (after a refund, say) but never more.
    function claim(Voucher calldata v, uint256 amount, uint256 fee, bytes calldata signature) external nonReentrant {
        if (msg.sender != protocol.settlement()) revert NotSettlement();
        if (protocol.paused()) revert ProtocolPaused();
        if (amount == 0) revert ZeroAmount();
        if (fee * 10_000 > amount * MAX_FEE_BPS) revert FeeTooHigh();

        Claimed storage c = claimedOf[v.holder][v.signer][v.payee];
        if (c.amount + amount > v.amount || c.fee + fee > v.fee) revert OverVoucher();
        if (!SignatureChecker.isValidSignatureNow(v.signer, hashVoucher(v), signature)) revert BadSignature();

        uint256 total = amount + fee;
        Allocation storage a = allocationOf[v.holder][v.signer];
        if (total > a.available) revert NotEnoughCredits();
        a.available -= uint128(total);
        c.amount += uint128(amount);
        c.fee += uint128(fee);
        totalCredits -= total;

        usdc.safeTransfer(v.payee, amount);
        if (fee != 0) usdc.safeTransfer(protocol.revenue(), fee);
        emit CreditsClaimed(v.holder, v.signer, v.payee, amount, fee);
    }

    /// @notice USDC held against credits owed. `held` is never below `owed`.
    function backing() external view returns (uint256 held, uint256 owed) {
        return (usdc.balanceOf(address(this)), totalCredits);
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Rovix Reserve"), keccak256("1"), block.chainid, address(this))
        );
    }

    function hashVoucher(Voucher calldata v) public view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(VOUCHER_TYPEHASH, v.holder, v.signer, v.payee, v.amount, v.fee));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }
}
