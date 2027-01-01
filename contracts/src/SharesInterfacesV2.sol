// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IRovixShares} from "./SharesInterfaces.sol";

/// @dev What a RovixVaultV2 needs from its hub.
interface IRovixSharesV2 is IRovixShares {
    function worth(address stock, uint256 units) external view returns (uint256);
    function recordLine(address stock, uint256 keep) external;
}
