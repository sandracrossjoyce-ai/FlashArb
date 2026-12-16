// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import { IAaveV3Pool } from "./interfaces/IAaveV3Pool.sol";
import { IMorpho } from "./interfaces/IMorpho.sol";
import { IBalancerVault } from "./interfaces/IBalancerVault.sol";
import { IUniswapV3SwapRouter02 } from "./interfaces/IUniswapV3SwapRouter02.sol";
import { IUniswapV2Router02 } from "./interfaces/IUniswapV2Router02.sol";
import { IAerodromeRouter } from "./interfaces/IAerodromeRouter.sol";
import { ISlipstreamRouter } from "./interfaces/ISlipstreamRouter.sol";

/**
 * @title FlashArbExecutor
 * @notice Atomic flash-loan arbitrage executor. Borrows one asset, runs a
 *         pre-validated swap plan, repays the loan, and sweeps profit.
 *
 * Safety model:
 *  - The keeper can only execute allowlisted routers with a plan that ends
 *    with at least `minProfit` of the borrowed asset above the pre-loan balance.
 *  - Every swap has a non-zero `minAmountOut`.
 *  - Profit is auto-swept to `profitRecipient`; the keeper can never withdraw.
 *  - Flash-loan callbacks are accepted only from the configured provider while
 *    an execution is active, and Aave additionally checks `initiator`.
 */
contract FlashArbExecutor is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant PROVIDER_AAVE = 0;
    uint8 public constant PROVIDER_MORPHO = 1;
    uint8 public constant PROVIDER_BALANCER = 2;

    uint8 public constant SWAP_UNISWAP_V3 = 0;
    uint8 public constant SWAP_UNISWAP_V2 = 1;
    uint8 public constant SWAP_AERODROME = 2;
    uint8 public constant SWAP_SLIPSTREAM = 3;

    address public immutable aavePool;
    address public immutable morpho;
    address public immutable balancerVault;

    address public keeper;
    address public profitRecipient;
    bool public paused;

    bool private _active;
    uint256 private _assetBalanceBefore;

    mapping(address => bool) public allowedRouters;

    struct SwapCall {
        uint8 kind;
        address router;
        address tokenIn;
        address tokenOut;
        uint256 amountIn; // 0 => use the full tokenIn balance
        uint256 minAmountOut;
        uint24 fee; // Uniswap V3 / PancakeSwap V3 fee OR Slipstream positive tickSpacing
        bool stable; // Aerodrome V2 only
        address factory; // Aerodrome V2 only
    }

    struct ArbParams {
        uint8 provider;
        address asset;
        uint256 amount;
        uint256 minProfit;
        uint256 deadline;
        SwapCall[] swaps;
    }

    event ArbExecuted(address indexed asset, uint256 amount, uint256 profit, uint8 provider);
    event ProfitSwept(address indexed asset, address indexed recipient, uint256 amount);
    event KeeperUpdated(address indexed keeper);
    event RouterUpdated(address indexed router, bool allowed);
    event ProfitRecipientUpdated(address indexed recipient);
    event PausedUpdated(bool paused);

    error NotKeeper();
    error NotFlashProvider();
    error Inactive();
    error ContractPaused();
    error Expired();
    error EmptyPlan();
    error InvalidProvider();
    error InvalidSwapKind();
    error InvalidRouter();
    error InvalidToken();
    error InvalidCallback();
    error ZeroMinOut();
    error ZeroMinProfit();
    error NotProfitable(uint256 balance, uint256 required);
    error InsufficientOutput(uint256 received, uint256 minimum);
    error ZeroAddress();

    constructor(address _aavePool, address _morpho, address _balancerVault) Ownable(msg.sender) {
        if (_aavePool == address(0) || _morpho == address(0) || _balancerVault == address(0)) {
            revert ZeroAddress();
        }
        aavePool = _aavePool;
        morpho = _morpho;
        balancerVault = _balancerVault;
        keeper = msg.sender;
        profitRecipient = msg.sender;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper) revert NotKeeper();
        _;
    }

    // ---------------------------------------------------------------------
    // Execution
    // ---------------------------------------------------------------------

    function execute(ArbParams calldata params) external onlyKeeper nonReentrant {
        if (paused) revert ContractPaused();
        if (block.timestamp > params.deadline) revert Expired();
        if (params.amount == 0 || params.swaps.length == 0) revert EmptyPlan();
        if (params.minProfit == 0) revert ZeroMinProfit();
        if (params.provider > PROVIDER_BALANCER) revert InvalidProvider();
        _validateSwaps(params.swaps);

        _assetBalanceBefore = IERC20(params.asset).balanceOf(address(this));
        _active = true;

        if (params.provider == PROVIDER_AAVE) {
            IAaveV3Pool(aavePool)
                .flashLoanSimple(address(this), params.asset, params.amount, abi.encode(params), 0);
        } else if (params.provider == PROVIDER_MORPHO) {
            IMorpho(morpho).flashLoan(params.asset, params.amount, abi.encode(params));
        } else {
            address[] memory assets = new address[](1);
            assets[0] = params.asset;
            uint256[] memory amounts = new uint256[](1);
            amounts[0] = params.amount;
            IBalancerVault(balancerVault)
                .flashLoan(address(this), assets, amounts, abi.encode(params));
        }

        _active = false;
        _sweepProfit(params.asset);
    }

    /// @notice Aave V3 callback.
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external returns (bool) {
        if (msg.sender != aavePool) revert NotFlashProvider();
        if (initiator != address(this)) revert InvalidCallback();
        if (!_active) revert Inactive();

        ArbParams memory arb = abi.decode(params, (ArbParams));
        if (asset != arb.asset || amount != arb.amount) revert InvalidCallback();

        _runSwaps(arb);
        _settle(asset, amount + premium, arb.minProfit, PROVIDER_AAVE);
        return true;
    }

    /// @notice Morpho Blue callback.
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external {
        if (msg.sender != morpho) revert NotFlashProvider();
        if (!_active) revert Inactive();

        ArbParams memory arb = abi.decode(data, (ArbParams));
        if (assets != arb.amount) revert InvalidCallback();

        _runSwaps(arb);
        _settle(arb.asset, assets, arb.minProfit, PROVIDER_MORPHO);
    }

    /// @notice Balancer V2 Vault callback.
    function receiveFlashLoan(
        address[] calldata tokens,
        uint256[] calldata amounts,
        uint256[] calldata feeAmounts,
        bytes calldata userData
    ) external {
        if (msg.sender != balancerVault) revert NotFlashProvider();
        if (!_active) revert Inactive();
        if (tokens.length != 1 || amounts.length != 1 || feeAmounts.length != 1) {
            revert InvalidCallback();
        }

        ArbParams memory arb = abi.decode(userData, (ArbParams));
        if (tokens[0] != arb.asset || amounts[0] != arb.amount) revert InvalidCallback();

        _runSwaps(arb);
        _settle(arb.asset, amounts[0] + feeAmounts[0], arb.minProfit, PROVIDER_BALANCER);
    }

    function _validateSwaps(SwapCall[] calldata swaps) private view {
        for (uint256 i = 0; i < swaps.length; i++) {
            SwapCall calldata s = swaps[i];
            if (s.kind > SWAP_SLIPSTREAM) revert InvalidSwapKind();
            if (!allowedRouters[s.router]) revert InvalidRouter();
            if (s.tokenIn == address(0) || s.tokenOut == address(0)) revert InvalidToken();
            if (s.tokenIn == s.tokenOut) revert InvalidToken();
            if (s.minAmountOut == 0) revert ZeroMinOut();
            if (s.kind == SWAP_AERODROME && s.factory == address(0)) revert InvalidToken();
            if (s.kind == SWAP_SLIPSTREAM && (s.fee == 0 || s.fee > uint24(type(int24).max))) {
                revert InvalidSwapKind();
            }
        }
    }

    function _runSwaps(ArbParams memory arb) private {
        for (uint256 i = 0; i < arb.swaps.length; i++) {
            SwapCall memory s = arb.swaps[i];
            uint256 amountIn =
                s.amountIn == 0 ? IERC20(s.tokenIn).balanceOf(address(this)) : s.amountIn;
            if (amountIn == 0) revert EmptyPlan();

            uint256 balanceBefore = IERC20(s.tokenOut).balanceOf(address(this));

            IERC20(s.tokenIn).forceApprove(s.router, amountIn);

            if (s.kind == SWAP_UNISWAP_V3) {
                IUniswapV3SwapRouter02(s.router)
                    .exactInputSingle(
                        IUniswapV3SwapRouter02.ExactInputSingleParams({
                            tokenIn: s.tokenIn,
                            tokenOut: s.tokenOut,
                            fee: s.fee,
                            recipient: address(this),
                            amountIn: amountIn,
                            amountOutMinimum: s.minAmountOut,
                            sqrtPriceLimitX96: 0
                        })
                    );
            } else if (s.kind == SWAP_UNISWAP_V2) {
                address[] memory path = new address[](2);
                path[0] = s.tokenIn;
                path[1] = s.tokenOut;
                IUniswapV2Router02(s.router)
                    .swapExactTokensForTokens(
                        amountIn, s.minAmountOut, path, address(this), block.timestamp
                    );
            } else if (s.kind == SWAP_AERODROME) {
                IAerodromeRouter.Route[] memory routes = new IAerodromeRouter.Route[](1);
                routes[0] = IAerodromeRouter.Route({
                    from: s.tokenIn, to: s.tokenOut, stable: s.stable, factory: s.factory
                });
                IAerodromeRouter(s.router)
                    .swapExactTokensForTokens(
                        amountIn, s.minAmountOut, routes, address(this), block.timestamp
                    );
            } else {
                ISlipstreamRouter(s.router)
                    .exactInputSingle(
                        ISlipstreamRouter.ExactInputSingleParams({
                            tokenIn: s.tokenIn,
                            tokenOut: s.tokenOut,
                            tickSpacing: int24(int256(uint256(s.fee))),
                            recipient: address(this),
                            deadline: block.timestamp,
                            amountIn: amountIn,
                            amountOutMinimum: s.minAmountOut,
                            sqrtPriceLimitX96: 0
                        })
                    );
            }

            // Defensive check in addition to the router's own slippage check.
            uint256 received = IERC20(s.tokenOut).balanceOf(address(this)) - balanceBefore;
            if (received < s.minAmountOut) revert InsufficientOutput(received, s.minAmountOut);

            // Anti-honeypot / anti-approval-abuse: never leave a live allowance.
            IERC20(s.tokenIn).forceApprove(s.router, 0);
        }
    }

    function _settle(address asset, uint256 owed, uint256 minProfit, uint8 provider) private {
        uint256 balance = IERC20(asset).balanceOf(address(this));
        uint256 required = _assetBalanceBefore + owed + minProfit;
        if (balance < required) revert NotProfitable(balance, required);

        // Balancer V2 verifies its post-loan balance delta rather than calling
        // transferFrom, so repayment must be pushed back inside the callback.
        // Aave V3 and Morpho pull repayment with transferFrom after the
        // callback.
        if (provider == PROVIDER_BALANCER) {
            IERC20(asset).safeTransfer(balancerVault, owed);
        } else {
            address spender = provider == PROVIDER_AAVE ? aavePool : morpho;
            IERC20(asset).forceApprove(spender, owed);
        }

        emit ArbExecuted(asset, owed, balance - _assetBalanceBefore - owed, provider);
    }

    function _sweepProfit(address asset) private {
        uint256 balance = IERC20(asset).balanceOf(address(this));
        if (balance > _assetBalanceBefore) {
            uint256 profit = balance - _assetBalanceBefore;
            IERC20(asset).safeTransfer(profitRecipient, profit);
            emit ProfitSwept(asset, profitRecipient, profit);
        }
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    function setKeeper(address newKeeper) external onlyOwner {
        if (newKeeper == address(0)) revert ZeroAddress();
        keeper = newKeeper;
        emit KeeperUpdated(newKeeper);
    }

    function setProfitRecipient(address newRecipient) external onlyOwner {
        if (newRecipient == address(0)) revert ZeroAddress();
        profitRecipient = newRecipient;
        emit ProfitRecipientUpdated(newRecipient);
    }

    function setRouter(address router, bool allowed) external onlyOwner {
        if (router == address(0)) revert ZeroAddress();
        allowedRouters[router] = allowed;
        emit RouterUpdated(router, allowed);
    }

    function setPaused(bool newPaused) external onlyOwner {
        paused = newPaused;
        emit PausedUpdated(newPaused);
    }

    /// @notice Rescue tokens sent to the contract by mistake. Never callable
    ///         during an active flash loan.
    function sweep(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (_active) revert Inactive();
        if (to == address(0)) revert ZeroAddress();
        IERC20(token).safeTransfer(to, amount);
    }
}
