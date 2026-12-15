// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { Test } from "forge-std/Test.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import { FlashArbExecutor } from "../src/FlashArbExecutor.sol";
import { IAerodromeRouter } from "../src/interfaces/IAerodromeRouter.sol";
import { IUniswapV3SwapRouter02 } from "../src/interfaces/IUniswapV3SwapRouter02.sol";

/**
 * @notice Live Base mainnet fork tests against real Aave V3, Morpho Blue,
 *         Balancer V2 Vault, Uniswap V3 SwapRouter02, and Aerodrome Router.
 *
 * Skipped by default so offline `forge test` stays deterministic. Run with:
 *   RUN_FORK_TESTS=true BASE_RPC_URL=<base_rpc> forge test --match-contract FlashArbExecutorForkTest -vvv
 */
contract FlashArbExecutorForkTest is Test {
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    address internal constant AAVE_POOL = 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5;
    address internal constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address internal constant BALANCER_VAULT = 0xBA12222222228d8Ba445958a75a0704d566BF2C8;

    address internal constant UNIV3_ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address internal constant SUSHI_V2_ROUTER = 0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891;
    address internal constant AERODROME_ROUTER = 0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43;
    address internal constant AERODROME_FACTORY = 0x420DD381b31aEf6683db6B902084cB0FFECe40Da;

    FlashArbExecutor internal executor;
    address internal treasury = makeAddr("treasury");
    address internal whale = makeAddr("whale");

    function setUp() public {
        if (!vm.envOr("RUN_FORK_TESTS", false)) {
            vm.skip(true);
            return;
        }

        string memory rpcUrl = vm.envString("BASE_RPC_URL");
        vm.createSelectFork(rpcUrl);

        executor = new FlashArbExecutor(AAVE_POOL, MORPHO, BALANCER_VAULT);
        executor.setRouter(UNIV3_ROUTER, true);
        executor.setRouter(SUSHI_V2_ROUTER, true);
        executor.setRouter(AERODROME_ROUTER, true);
        executor.setProfitRecipient(treasury);
    }

    function testFork_balancerFlashLoanAerodromeToUniV3Arb() public {
        // Push WETH price UP on Aerodrome volatile WETH/USDC via a whale buy.
        uint256 whaleUsdc = 500_000e6;
        deal(USDC, whale, whaleUsdc);
        vm.startPrank(whale);
        IERC20(USDC).approve(AERODROME_ROUTER, whaleUsdc);
        IAerodromeRouter.Route[] memory routes = new IAerodromeRouter.Route[](1);
        routes[0] = IAerodromeRouter.Route({
            from: USDC,
            to: WETH,
            stable: false,
            factory: AERODROME_FACTORY
        });
        IAerodromeRouter(AERODROME_ROUTER)
            .swapExactTokensForTokens(whaleUsdc, 1, routes, whale, block.timestamp + 60);
        vm.stopPrank();

        // Borrow 0.5 WETH from real Balancer V2 Vault, sell WETH->USDC on Aerodrome
        // (expensive WETH), buy USDC->WETH back on Uniswap V3 0.05% (cheaper WETH).
        FlashArbExecutor.SwapCall[] memory swaps = new FlashArbExecutor.SwapCall[](2);
        swaps[0] = FlashArbExecutor.SwapCall({
            kind: executor.SWAP_AERODROME(),
            router: AERODROME_ROUTER,
            tokenIn: WETH,
            tokenOut: USDC,
            amountIn: 0,
            minAmountOut: 1,
            fee: 0,
            stable: false,
            factory: AERODROME_FACTORY
        });
        swaps[1] = FlashArbExecutor.SwapCall({
            kind: executor.SWAP_UNISWAP_V3(),
            router: UNIV3_ROUTER,
            tokenIn: USDC,
            tokenOut: WETH,
            amountIn: 0,
            minAmountOut: 1,
            fee: 500,
            stable: false,
            factory: address(0)
        });

        FlashArbExecutor.ArbParams memory params = FlashArbExecutor.ArbParams({
            provider: executor.PROVIDER_BALANCER(),
            asset: WETH,
            amount: 0.5 ether,
            minProfit: 0.001 ether,
            deadline: block.timestamp + 60,
            swaps: swaps
        });

        uint256 treasuryBefore = IERC20(WETH).balanceOf(treasury);
        executor.execute(params);
        uint256 profit = IERC20(WETH).balanceOf(treasury) - treasuryBefore;

        assertGt(profit, 0.001 ether, "expected real WETH profit from Balancer -> Aero -> UniV3");
        assertEq(IERC20(WETH).balanceOf(address(executor)), 0);
        assertEq(IERC20(WETH).allowance(address(executor), BALANCER_VAULT), 0);
    }

    function testFork_morphoFlashLoanUniV3CrossTierArb() public {
        // Push WETH price UP on Uniswap V3 0.30% pool via a whale buy large
        // enough to move price past the 0.30% + 0.05% combined pool fees.
        uint256 whaleUsdc = 5_000_000e6;
        deal(USDC, whale, whaleUsdc);
        vm.startPrank(whale);
        IERC20(USDC).approve(UNIV3_ROUTER, whaleUsdc);
        IUniswapV3SwapRouter02(UNIV3_ROUTER)
            .exactInputSingle(
                IUniswapV3SwapRouter02.ExactInputSingleParams({
                    tokenIn: USDC,
                    tokenOut: WETH,
                    fee: 3_000,
                    recipient: whale,
                    amountIn: whaleUsdc,
                    amountOutMinimum: 1,
                    sqrtPriceLimitX96: 0
                })
            );
        vm.stopPrank();

        // Borrow 0.5 WETH from real Morpho Blue, sell WETH->USDC on UniV3 0.30%,
        // buy USDC->WETH back on UniV3 0.05%.
        FlashArbExecutor.SwapCall[] memory swaps = new FlashArbExecutor.SwapCall[](2);
        swaps[0] = FlashArbExecutor.SwapCall({
            kind: executor.SWAP_UNISWAP_V3(),
            router: UNIV3_ROUTER,
            tokenIn: WETH,
            tokenOut: USDC,
            amountIn: 0,
            minAmountOut: 1,
            fee: 3_000,
            stable: false,
            factory: address(0)
        });
        swaps[1] = FlashArbExecutor.SwapCall({
            kind: executor.SWAP_UNISWAP_V3(),
            router: UNIV3_ROUTER,
            tokenIn: USDC,
            tokenOut: WETH,
            amountIn: 0,
            minAmountOut: 1,
            fee: 500,
            stable: false,
            factory: address(0)
        });

        FlashArbExecutor.ArbParams memory params = FlashArbExecutor.ArbParams({
            provider: executor.PROVIDER_MORPHO(),
            asset: WETH,
            amount: 0.5 ether,
            minProfit: 0.001 ether,
            deadline: block.timestamp + 60,
            swaps: swaps
        });

        uint256 treasuryBefore = IERC20(WETH).balanceOf(treasury);
        executor.execute(params);
        uint256 profit = IERC20(WETH).balanceOf(treasury) - treasuryBefore;

        assertGt(profit, 0.001 ether, "expected real WETH profit from Morpho -> UniV3");
        assertEq(IERC20(WETH).balanceOf(address(executor)), 0);
    }

    function testFork_aaveFlashLoanRevertsAtomicallyWhenUnprofitable() public {
        FlashArbExecutor.SwapCall[] memory swaps = new FlashArbExecutor.SwapCall[](2);
        swaps[0] = FlashArbExecutor.SwapCall({
            kind: executor.SWAP_UNISWAP_V3(),
            router: UNIV3_ROUTER,
            tokenIn: WETH,
            tokenOut: USDC,
            amountIn: 0,
            minAmountOut: 1,
            fee: 500,
            stable: false,
            factory: address(0)
        });
        swaps[1] = FlashArbExecutor.SwapCall({
            kind: executor.SWAP_UNISWAP_V3(),
            router: UNIV3_ROUTER,
            tokenIn: USDC,
            tokenOut: WETH,
            amountIn: 0,
            minAmountOut: 1,
            fee: 500,
            stable: false,
            factory: address(0)
        });

        FlashArbExecutor.ArbParams memory params = FlashArbExecutor.ArbParams({
            provider: executor.PROVIDER_AAVE(),
            asset: WETH,
            amount: 0.5 ether,
            minProfit: 1,
            deadline: block.timestamp + 60,
            swaps: swaps
        });

        vm.expectRevert();
        executor.execute(params);
    }
}
