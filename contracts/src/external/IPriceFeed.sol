// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @dev Chainlink's feed interface. Coinbase's stock feeds already include the share multiplier.
interface IPriceFeed {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}
