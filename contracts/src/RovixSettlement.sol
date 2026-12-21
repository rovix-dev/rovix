// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {IRovixAccount, IRovixProtocol, IRovixReserve, Payment, Voucher} from "./Interfaces.sol";

/// @title RovixSettlement
/// @notice Submits signed payments in batches and records receipt roots. Holds no
///         funds. Operators can only pass along what agents signed.
contract RovixSettlement {
    struct PaymentItem {
        address account;
        Payment payment;
        uint256 fee;
        bytes signature;
    }

    struct ClaimItem {
        Voucher voucher;
        uint256 amount;
        uint256 fee;
        bytes signature;
    }

    struct ReceiptRoot {
        bytes32 root;
        uint64 committedAt;
        uint64 count;
    }

    /// @dev Checked before each item. Without it, gas estimation can settle on an amount
    ///      where an item runs out of gas, gets caught, and is reported as failed.
    uint256 public constant GAS_PER_ITEM = 300_000;

    IRovixProtocol public immutable protocol;
    mapping(address => bool) public isOperator;
    ReceiptRoot[] private _roots;

    event OperatorSet(address indexed operator, bool allowed);
    event PaymentFailed(address indexed account, uint256 indexed agentId, uint256 nonce, bytes reason);
    event ClaimFailed(address indexed holder, address indexed signer, address indexed payee, bytes reason);
    event ReceiptsCommitted(uint256 indexed batch, bytes32 root, uint256 count);

    error NotOperator();
    error NotProtocol();
    error EmptyBatch();
    error NotEnoughGas();

    modifier onlyOperator() {
        if (!isOperator[msg.sender]) revert NotOperator();
        _;
    }

    constructor(IRovixProtocol protocol_) {
        protocol = protocol_;
    }

    function setOperator(address operator, bool allowed) external {
        if (msg.sender != address(protocol)) revert NotProtocol();
        isOperator[operator] = allowed;
        emit OperatorSet(operator, allowed);
    }

    /// @notice Settle payments one by one. A failure is reported and skipped, so one
    ///         bad payment cannot hold up the others.
    function settle(PaymentItem[] calldata items) external onlyOperator {
        for (uint256 i; i < items.length; ++i) {
            if (gasleft() < GAS_PER_ITEM) revert NotEnoughGas();
            PaymentItem calldata it = items[i];
            if (!protocol.isAccount(it.account)) {
                emit PaymentFailed(it.account, it.payment.agentId, it.payment.nonce, "unknown account");
                continue;
            }
            try IRovixAccount(it.account).pay(it.payment, it.fee, it.signature) {}
            catch (bytes memory reason) {
                emit PaymentFailed(it.account, it.payment.agentId, it.payment.nonce, reason);
            }
        }
    }

    function claimCredits(ClaimItem[] calldata items) external onlyOperator {
        IRovixReserve reserve = IRovixReserve(protocol.reserve());
        for (uint256 i; i < items.length; ++i) {
            if (gasleft() < GAS_PER_ITEM) revert NotEnoughGas();
            ClaimItem calldata it = items[i];
            try reserve.claim(it.voucher, it.amount, it.fee, it.signature) {}
            catch (bytes memory reason) {
                emit ClaimFailed(it.voucher.holder, it.voucher.signer, it.voucher.payee, reason);
            }
        }
    }

    /// @notice Anchor a batch of receipts. Roots can be added, never changed.
    function commitReceipts(bytes32 root, uint64 count) external onlyOperator returns (uint256 batch) {
        if (root == bytes32(0) || count == 0) revert EmptyBatch();
        batch = _roots.length;
        _roots.push(ReceiptRoot(root, uint64(block.timestamp), count));
        emit ReceiptsCommitted(batch, root, count);
    }

    function receiptRoot(uint256 batch) external view returns (ReceiptRoot memory) {
        return _roots[batch];
    }

    function receiptBatches() external view returns (uint256) {
        return _roots.length;
    }

    function verifyReceipt(uint256 batch, bytes32 leaf, bytes32[] calldata proof) external view returns (bool) {
        return batch < _roots.length && MerkleProof.verifyCalldata(proof, _roots[batch].root, leaf);
    }
}
