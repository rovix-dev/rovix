// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IOwned, IRovixProtocol} from "./Interfaces.sol";
import {IRovixTrade, RovixDesk} from "./RovixDesk.sol";
import {Market, RovixMarkets} from "./RovixMarkets.sol";

interface IOperatorList {
    function isOperator(address who) external view returns (bool);
}

/// @title RovixTrade
/// @notice Opens trading desks. The Rovix admin can change how much one desk may hold, and can
///         pause trading with the rest of the protocol. It has no power over any desk's money.
contract RovixTrade is IRovixTrade {
    using SafeERC20 for IERC20;

    IRovixProtocol public immutable protocol;
    IERC20 public immutable usdc;
    RovixMarkets public immutable markets;
    address public immutable deskImplementation;
    /// @notice The most a desk may be worth when its owner adds money. It can grow past it.
    uint256 public mostPerDesk;

    mapping(address owner => address[]) private _desks;
    mapping(address => bool) public isDesk;

    event DeskOpened(address indexed owner, address indexed desk, address indexed signer);
    event MostPerDeskSet(uint256 amount);

    error NotAdmin();
    error TradingPaused();
    error OverDeskLimit();
    error TooLittle();

    constructor(IRovixProtocol protocol_, Market[] memory list, uint256 mostPerDesk_) {
        protocol = protocol_;
        usdc = IERC20(protocol_.usdc());
        markets = new RovixMarkets(usdc, list);
        deskImplementation = address(new RovixDesk(this));
        mostPerDesk = mostPerDesk_;
    }

    /// @notice Open a desk with its first money, limits and the agent that may trade on it.
    function open(address signer, RovixDesk.Limits calldata limits, bool plans, uint256 amount)
        external
        returns (address desk)
    {
        if (paused()) revert TradingPaused();
        if (amount < 1e6) revert TooLittle();
        if (amount > mostPerDesk) revert OverDeskLimit();
        desk = Clones.clone(deskImplementation);
        isDesk[desk] = true;
        _desks[msg.sender].push(desk);
        emit DeskOpened(msg.sender, desk, signer);
        RovixDesk(desk).open(msg.sender, signer, limits, plans, amount);
        usdc.safeTransferFrom(msg.sender, desk, amount);
    }

    function desksOf(address owner) external view returns (address[] memory) {
        return _desks[owner];
    }

    function setMostPerDesk(uint256 amount) external {
        if (msg.sender != IOwned(address(protocol)).owner()) revert NotAdmin();
        mostPerDesk = amount;
        emit MostPerDeskSet(amount);
    }

    function paused() public view returns (bool) {
        return protocol.paused();
    }

    function isOperator(address who) external view returns (bool) {
        return IOperatorList(protocol.settlement()).isOperator(who);
    }
}
