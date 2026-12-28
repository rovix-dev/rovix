// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISwapRouter02} from "../src/external/ISwapRouter02.sol";

/// @dev Local test money. Same decimals, name and EIP-3009 call as Base Sepolia USDC.
contract TestUSDC is ERC20("USDC", "USDC") {
    bytes32 constant TRANSFER_TYPEHASH = keccak256(
        "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );
    mapping(address => mapping(bytes32 => bool)) public authorizationState;
    mapping(address => bool) public blocked;

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlocked(address who, bool value) external {
        blocked[who] = value;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked[from] && !blocked[to], "Blacklistable: account is blacklisted");
        super._update(from, to, value);
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("USDC"),
                keccak256("2"),
                block.chainid,
                address(this)
            )
        );
    }

    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external {
        require(block.timestamp > validAfter && block.timestamp < validBefore, "auth window");
        require(!authorizationState[from][nonce], "auth used");
        bytes32 h = keccak256(abi.encode(TRANSFER_TYPEHASH, from, to, value, validAfter, validBefore, nonce));
        require(
            ECDSA.recover(keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), h)), signature) == from, "bad sig"
        );
        authorizationState[from][nonce] = true;
        _transfer(from, to, value);
    }
}

contract TestToken is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {
        _mint(msg.sender, 1_000_000_000 ether);
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }
}

/// @dev Swaps at a set rate from its own balance. `lie` makes it over-report.
contract TestRouter is ISwapRouter02 {
    uint256 public num = 1;
    uint256 public den = 1;
    bool public lie;

    function setRate(uint256 n, uint256 d, bool lie_) external {
        num = n;
        den = d;
        lie = lie_;
    }

    function exactInputSingle(ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        return _swap(p.tokenIn, p.tokenOut, p.amountIn, p.amountOutMinimum, p.recipient);
    }

    function exactInput(ExactInputParams calldata p) external payable returns (uint256 out) {
        address tokenIn = address(bytes20(p.path[:20]));
        address tokenOut = address(bytes20(p.path[p.path.length - 20:]));
        return _swap(tokenIn, tokenOut, p.amountIn, p.amountOutMinimum, p.recipient);
    }

    function _swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 min, address to)
        private
        returns (uint256 out)
    {
        IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        out = (amountIn * num) / den;
        if (lie) {
            IERC20(tokenOut).transfer(to, out / 2);
            return out;
        }
        require(out >= min, "Too little received");
        IERC20(tokenOut).transfer(to, out);
    }
}

/// @dev A stock token: 8 decimals, like the ones Coinbase issues.
contract TestStock is ERC20("NVIDIA", "NVDAc") {
    function decimals() public pure override returns (uint8) {
        return 8;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract TestFeed {
    int256 public answer;
    uint256 public updatedAt;

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function set(int256 answer_, uint256 updatedAt_) external {
        answer = answer_;
        updatedAt = updatedAt_;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

interface ISwapCallback {
    function uniswapV3SwapCallback(int256 amount0, int256 amount1, bytes calldata data) external;
}

/// @dev Sells USDC for a stock at a set price, through the same call and callback as a real
///      pool: money out first, then payment. `short` makes it pay out less than asked.
contract TestPool {
    address public immutable token0;
    address public immutable token1;
    address public immutable usdc;
    uint256 public price;
    bool public short;

    constructor(address t0, address t1, address usdc_) {
        token0 = t0;
        token1 = t1;
        usdc = usdc_;
    }

    /// @param price_ Dollars per share, with 8 decimals.
    function set(uint256 price_, bool short_) external {
        price = price_;
        short = short_;
    }

    function swap(address to, bool zeroForOne, int256 amount, uint160, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1)
    {
        if (amount > 0) return _exactIn(to, zeroForOne, uint256(amount), data);
        address stock = zeroForOne ? token0 : token1;
        require(amount < 0 && stock != usdc, "exact output of USDC only");
        uint256 out = uint256(-amount);
        // USDC has 6 decimals, the stock 8 and the price 8.
        uint256 owed = (out * 1e10 + price - 1) / price;
        IERC20(usdc).transfer(to, short ? out / 2 : out);
        uint256 before = IERC20(stock).balanceOf(address(this));
        (amount0, amount1) = zeroForOne ? (int256(owed), amount) : (amount, int256(owed));
        ISwapCallback(msg.sender).uniswapV3SwapCallback(amount0, amount1, data);
        require(IERC20(stock).balanceOf(address(this)) >= before + owed, "not paid");
    }

    /// @dev Takes an exact amount in, either way. `short` pays out half of what it should.
    function _exactIn(address to, bool zeroForOne, uint256 paid, bytes calldata data)
        private
        returns (int256 amount0, int256 amount1)
    {
        (address tin, address tout) = zeroForOne ? (token0, token1) : (token1, token0);
        uint256 out = tin == usdc ? (paid * 1e10) / price : (paid * price) / 1e10;
        if (short) out /= 2;
        IERC20(tout).transfer(to, out);
        uint256 before = IERC20(tin).balanceOf(address(this));
        (amount0, amount1) = zeroForOne ? (int256(paid), -int256(out)) : (-int256(out), int256(paid));
        ISwapCallback(msg.sender).uniswapV3SwapCallback(amount0, amount1, data);
        require(IERC20(tin).balanceOf(address(this)) >= before + paid, "not paid");
    }
}

/// @dev The parts of the ERC-8004 registries Rovix uses, with the same signatures, events and
///      rule against giving feedback on your own agent.
contract TestIdentity {
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => string) public tokenURI;
    uint256 public count;

    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);

    function register(string memory agentURI) external returns (uint256 agentId) {
        agentId = ++count;
        ownerOf[agentId] = msg.sender;
        tokenURI[agentId] = agentURI;
        emit Registered(agentId, agentURI, msg.sender);
    }

    function isAuthorizedOrOwner(address who, uint256 agentId) external view returns (bool) {
        require(ownerOf[agentId] != address(0), "ERC721NonexistentToken");
        return ownerOf[agentId] == who;
    }
}

contract TestReputation {
    TestIdentity public immutable identity;
    mapping(uint256 => uint64) public given;

    event NewFeedback(
        uint256 indexed agentId,
        address indexed clientAddress,
        uint64 feedbackIndex,
        int128 value,
        uint8 valueDecimals,
        string indexed indexedTag1,
        string tag1,
        string tag2,
        string endpoint,
        string feedbackURI,
        bytes32 feedbackHash
    );

    constructor(TestIdentity identity_) {
        identity = identity_;
    }

    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external {
        require(!identity.isAuthorizedOrOwner(msg.sender, agentId), "Self-feedback not allowed");
        endpoint;
        _record(agentId, value, valueDecimals, tag1, tag2, feedbackURI, feedbackHash);
    }

    function _record(
        uint256 agentId,
        int128 value,
        uint8 decimals,
        string memory tag1,
        string memory tag2,
        string memory uri,
        bytes32 hash
    ) private {
        emit NewFeedback(agentId, msg.sender, ++given[agentId], value, decimals, tag1, tag1, tag2, "", uri, hash);
    }
}

/// @dev A lending vault that earns when someone sends it USDC and loses when told to.
contract TestVault is ERC4626 {
    bool public dry;

    constructor(IERC20 usdc_) ERC20("Test Vault", "tvUSDC") ERC4626(usdc_) {}

    function _decimalsOffset() internal pure override returns (uint8) {
        return 12;
    }

    function lose(uint256 amount) external {
        SafeERC20.safeTransfer(IERC20(asset()), address(0xdead), amount);
    }

    function setDry(bool dry_) external {
        dry = dry_;
    }

    function _withdraw(address caller, address to, address owner, uint256 assets, uint256 shares) internal override {
        require(!dry, "no liquidity");
        super._withdraw(caller, to, owner, assets, shares);
    }
}

/// @dev A contract as an agent's key. It says yes when asked, and once turned, burns all the gas it is given.
contract TestSigner {
    bool public burns;

    function turn(bool burns_) external {
        burns = burns_;
    }

    function isValidSignature(bytes32, bytes calldata) external view returns (bytes4) {
        if (burns) {
            uint256 x;
            while (gasleft() > 200) ++x;
            assembly ("memory-safe") {
                invalid()
            }
        }
        return 0x1626ba7e;
    }
}
