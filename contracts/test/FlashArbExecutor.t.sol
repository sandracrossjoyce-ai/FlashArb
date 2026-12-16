// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { Test } from "forge-std/Test.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import { FlashArbExecutor } from "../src/FlashArbExecutor.sol";
import { IUniswapV3SwapRouter02 } from "../src/interfaces/IUniswapV3SwapRouter02.sol";
import { IUniswapV2Router02 } from "../src/interfaces/IUniswapV2Router02.sol";
import { IAerodromeRouter } from "../src/interfaces/IAerodromeRouter.sol";
import { ISlipstreamRouter } from "../src/interfaces/ISlipstreamRouter.sol";

contract MockERC20 is ERC20 {
    constructor(string memory name, string memory symbol) ERC20(name, symbol) { }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

interface IAaveFlashLoanReceiver {
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external returns (bool);
}

contract MockAavePool {
    using SafeERC20 for IERC20;

    uint256 public premiumBps = 5;

    function setPremiumBps(uint256 newPremiumBps) external {
        premiumBps = newPremiumBps;
    }

    function flashLoanSimple(
        address receiver,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16
    ) external {
        uint256 premium = (amount * premiumBps) / 10_000;
        IERC20(asset).safeTransfer(receiver, amount);
        bool ok = IAaveFlashLoanReceiver(receiver)
            .executeOperation(asset, amount, premium, msg.sender, params);
        require(ok, "callback failed");
        IERC20(asset).safeTransferFrom(receiver, address(this), amount + premium);
    }
}

interface IMorphoFlashLoanReceiver {
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external;
}

contract MockMorpho {
    using SafeERC20 for IERC20;

    function flashLoan(address token, uint256 assets, bytes calldata data) external {
        IERC20(token).safeTransfer(msg.sender, assets);
        IMorphoFlashLoanReceiver(msg.sender).onMorphoFlashLoan(assets, data);
        IERC20(token).safeTransferFrom(msg.sender, address(this), assets);
    }
}

interface IBalancerFlashLoanReceiver {
    function receiveFlashLoan(
        address[] calldata tokens,
        uint256[] calldata amounts,
        uint256[] calldata feeAmounts,
        bytes calldata userData
    ) external;
}

contract MockBalancerVault {
    using SafeERC20 for IERC20;

    uint256 public feeBps = 0;

    function setFeeBps(uint256 newFeeBps) external {
        feeBps = newFeeBps;
    }

    function flashLoan(
        address recipient,
        address[] calldata tokens,
        uint256[] calldata amounts,
        bytes calldata userData
    ) external {
        require(tokens.length == 1 && amounts.length == 1, "one asset");
        uint256 fee = (amounts[0] * feeBps) / 10_000;
        uint256[] memory feeAmounts = new uint256[](1);
        feeAmounts[0] = fee;

        uint256 balanceBefore = IERC20(tokens[0]).balanceOf(address(this));
        IERC20(tokens[0]).safeTransfer(recipient, amounts[0]);
        IBalancerFlashLoanReceiver(recipient)
            .receiveFlashLoan(tokens, amounts, feeAmounts, userData);
        require(
            IERC20(tokens[0]).balanceOf(address(this)) >= balanceBefore + fee,
            "BAL#515"
        );
    }
}

contract MockUniswapV3Router {
    using SafeERC20 for IERC20;

    mapping(address => mapping(address => uint256)) public rateBps;

    function setRate(address tokenIn, address tokenOut, uint256 rate) external {
        rateBps[tokenIn][tokenOut] = rate;
    }

    function exactInputSingle(IUniswapV3SwapRouter02.ExactInputSingleParams calldata params)
        external
        payable
        returns (uint256 amountOut)
    {
        uint256 rate = rateBps[params.tokenIn][params.tokenOut];
        require(rate > 0, "rate not set");
        amountOut = (params.amountIn * rate) / 10_000;
        require(amountOut >= params.amountOutMinimum, "slippage");

        IERC20(params.tokenIn).safeTransferFrom(msg.sender, address(this), params.amountIn);
        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
    }
}

contract MockUniswapV2Router {
    using SafeERC20 for IERC20;

    mapping(address => mapping(address => uint256)) public rateBps;

    function setRate(address tokenIn, address tokenOut, uint256 rate) external {
        rateBps[tokenIn][tokenOut] = rate;
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256
    ) external returns (uint256[] memory amounts) {
        require(path.length == 2, "path");
        uint256 rate = rateBps[path[0]][path[1]];
        require(rate > 0, "rate not set");
        uint256 amountOut = (amountIn * rate) / 10_000;
        require(amountOut >= amountOutMin, "slippage");

        IERC20(path[0]).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(path[1]).safeTransfer(to, amountOut);

        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = amountOut;
    }
}

contract MockAerodromeRouter {
    using SafeERC20 for IERC20;

    mapping(address => mapping(address => uint256)) public rateBps;

    function setRate(address tokenIn, address tokenOut, uint256 rate) external {
        rateBps[tokenIn][tokenOut] = rate;
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        IAerodromeRouter.Route[] calldata routes,
        address to,
        uint256
    ) external returns (uint256[] memory amounts) {
        require(routes.length == 1, "routes");
        uint256 rate = rateBps[routes[0].from][routes[0].to];
        require(rate > 0, "rate not set");
        uint256 amountOut = (amountIn * rate) / 10_000;
        require(amountOut >= amountOutMin, "slippage");

        IERC20(routes[0].from).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(routes[0].to).safeTransfer(to, amountOut);

        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = amountOut;
    }
}

contract MockSlipstreamRouter {
    using SafeERC20 for IERC20;

    mapping(address => mapping(address => uint256)) public rateBps;
    int24 public lastTickSpacing;

    function setRate(address tokenIn, address tokenOut, uint256 rate) external {
        rateBps[tokenIn][tokenOut] = rate;
    }

    function exactInputSingle(ISlipstreamRouter.ExactInputSingleParams calldata params)
        external
        payable
        returns (uint256 amountOut)
    {
        require(params.tickSpacing > 0, "tickSpacing");
        require(params.deadline >= block.timestamp, "deadline");
        lastTickSpacing = params.tickSpacing;
        uint256 rate = rateBps[params.tokenIn][params.tokenOut];
        require(rate > 0, "rate not set");
        amountOut = (params.amountIn * rate) / 10_000;
        require(amountOut >= params.amountOutMinimum, "slippage");

        IERC20(params.tokenIn).safeTransferFrom(msg.sender, address(this), params.amountIn);
        IERC20(params.tokenOut).safeTransfer(params.recipient, amountOut);
    }
}

contract FlashArbExecutorTest is Test {
    MockERC20 internal weth;
    MockERC20 internal usdc;
    MockAavePool internal aave;
    MockMorpho internal morpho;
    MockBalancerVault internal balancer;
    MockUniswapV3Router internal v3Router;
    MockUniswapV2Router internal v2Router;
    MockAerodromeRouter internal aerodromeRouter;
    MockSlipstreamRouter internal slipstreamRouter;
    FlashArbExecutor internal executor;

    address internal alice = makeAddr("alice");
    address internal aerodromeFactory = makeAddr("aerodromeFactory");

    uint256 internal constant LOAN = 1_000e18;
    uint256 internal constant MIN_PROFIT = 1e18;

    function setUp() public {
        weth = new MockERC20("Wrapped Ether", "WETH");
        usdc = new MockERC20("USD Coin", "USDC");
        aave = new MockAavePool();
        morpho = new MockMorpho();
        balancer = new MockBalancerVault();
        v3Router = new MockUniswapV3Router();
        v2Router = new MockUniswapV2Router();
        aerodromeRouter = new MockAerodromeRouter();
        slipstreamRouter = new MockSlipstreamRouter();

        executor = new FlashArbExecutor(address(aave), address(morpho), address(balancer));
        executor.setRouter(address(v3Router), true);
        executor.setRouter(address(v2Router), true);
        executor.setRouter(address(aerodromeRouter), true);
        executor.setRouter(address(slipstreamRouter), true);

        // Liquidity for the flash loan providers and the mock venues.
        weth.mint(address(aave), 1_000_000e18);
        weth.mint(address(morpho), 1_000_000e18);
        weth.mint(address(balancer), 1_000_000e18);
        weth.mint(address(v3Router), 1_000_000e18);
        usdc.mint(address(v3Router), 1_000_000e18);
        weth.mint(address(v2Router), 1_000_000e18);
        usdc.mint(address(v2Router), 1_000_000e18);
        weth.mint(address(aerodromeRouter), 1_000_000e18);
        usdc.mint(address(aerodromeRouter), 1_000_000e18);
        weth.mint(address(slipstreamRouter), 1_000_000e18);
        usdc.mint(address(slipstreamRouter), 1_000_000e18);

        // 1 WETH -> 1 USDC, then 1 USDC -> 1.02 WETH.
        v3Router.setRate(address(weth), address(usdc), 10_000);
        v3Router.setRate(address(usdc), address(weth), 10_200);
        v2Router.setRate(address(weth), address(usdc), 10_000);
        v2Router.setRate(address(usdc), address(weth), 10_200);
        aerodromeRouter.setRate(address(weth), address(usdc), 10_000);
        aerodromeRouter.setRate(address(usdc), address(weth), 10_200);
        slipstreamRouter.setRate(address(weth), address(usdc), 10_000);
        slipstreamRouter.setRate(address(usdc), address(weth), 10_200);
    }

    function _params(uint8 provider, uint8 kind)
        internal
        view
        returns (FlashArbExecutor.ArbParams memory params)
    {
        FlashArbExecutor.SwapCall[] memory swaps = new FlashArbExecutor.SwapCall[](2);
        address router = kind == 0
            ? address(v3Router)
            : kind == 1
                ? address(v2Router)
                : kind == 2 ? address(aerodromeRouter) : address(slipstreamRouter);
        uint24 feeOrSpacing = kind == 3 ? 100 : 500;
        swaps[0] = FlashArbExecutor.SwapCall({
            kind: kind,
            router: router,
            tokenIn: address(weth),
            tokenOut: address(usdc),
            amountIn: 0,
            minAmountOut: 1_000e18,
            fee: feeOrSpacing,
            stable: false,
            factory: kind == 2 ? aerodromeFactory : address(0)
        });
        swaps[1] = FlashArbExecutor.SwapCall({
            kind: kind,
            router: router,
            tokenIn: address(usdc),
            tokenOut: address(weth),
            amountIn: 0,
            minAmountOut: 1_000e18,
            fee: feeOrSpacing,
            stable: false,
            factory: kind == 2 ? aerodromeFactory : address(0)
        });

        params = FlashArbExecutor.ArbParams({
            provider: provider,
            asset: address(weth),
            amount: LOAN,
            minProfit: MIN_PROFIT,
            deadline: block.timestamp + 300,
            swaps: swaps
        });
    }

    function test_aaveArbitragePaysLoanAndSweepsProfit() public {
        uint256 ownerBefore = weth.balanceOf(address(this));
        uint256 poolBefore = weth.balanceOf(address(aave));

        executor.execute(_params(0, 0));

        // 2% gross on the round trip, minus 5 bps Aave premium = 19.5 WETH.
        assertEq(weth.balanceOf(address(this)), ownerBefore + 19.5e18);
        assertEq(weth.balanceOf(address(aave)), poolBefore + 0.5e18);
        assertEq(weth.balanceOf(address(executor)), 0);
    }

    function test_morphoArbitrageIsFeeFree() public {
        uint256 ownerBefore = weth.balanceOf(address(this));
        uint256 morphoBefore = weth.balanceOf(address(morpho));

        executor.execute(_params(1, 0));

        assertEq(weth.balanceOf(address(this)), ownerBefore + 20e18);
        assertEq(weth.balanceOf(address(morpho)), morphoBefore);
        assertEq(weth.balanceOf(address(executor)), 0);
    }

    function test_balancerArbitrageIsFeeFree() public {
        uint256 ownerBefore = weth.balanceOf(address(this));
        uint256 vaultBefore = weth.balanceOf(address(balancer));

        executor.execute(_params(2, 0));

        assertEq(weth.balanceOf(address(this)), ownerBefore + 20e18);
        assertEq(weth.balanceOf(address(balancer)), vaultBefore);
        assertEq(weth.balanceOf(address(executor)), 0);
        assertEq(weth.allowance(address(executor), address(balancer)), 0);
    }

    function test_balancerPaysConfiguredFee() public {
        balancer.setFeeBps(5);
        uint256 ownerBefore = weth.balanceOf(address(this));
        uint256 vaultBefore = weth.balanceOf(address(balancer));

        executor.execute(_params(2, 0));

        assertEq(weth.balanceOf(address(this)), ownerBefore + 19.5e18);
        assertEq(weth.balanceOf(address(balancer)), vaultBefore + 0.5e18);
        assertEq(weth.balanceOf(address(executor)), 0);
        assertEq(weth.allowance(address(executor), address(balancer)), 0);
    }

    function test_revertsOnBalancerCallbackFromNonVault() public {
        vm.expectRevert(FlashArbExecutor.NotFlashProvider.selector);
        executor.receiveFlashLoan(
            new address[](0), new uint256[](0), new uint256[](0), ""
        );
    }

    function test_revertsOnUnknownProvider() public {
        vm.expectRevert(FlashArbExecutor.InvalidProvider.selector);
        executor.execute(_params(3, 0));
    }

    function test_v2RouteWorks() public {
        executor.execute(_params(0, 1));
        assertEq(weth.balanceOf(address(executor)), 0);
    }

    function test_aerodromeRouteWorks() public {
        executor.execute(_params(0, 2));
        assertEq(weth.balanceOf(address(executor)), 0);
    }

    function test_slipstreamRouteWorks() public {
        uint256 ownerBefore = weth.balanceOf(address(this));
        executor.execute(_params(1, 3));
        assertEq(weth.balanceOf(address(this)), ownerBefore + 20e18);
        assertEq(weth.balanceOf(address(executor)), 0);
        assertEq(slipstreamRouter.lastTickSpacing(), 100);
    }

    function test_revertsOnSlipstreamZeroTickSpacing() public {
        FlashArbExecutor.ArbParams memory params = _params(1, 3);
        params.swaps[0].fee = 0;
        vm.expectRevert(FlashArbExecutor.InvalidSwapKind.selector);
        executor.execute(params);
    }

    function test_revertsOnAerodromeWithoutFactory() public {
        FlashArbExecutor.ArbParams memory params = _params(0, 2);
        params.swaps[0].factory = address(0);
        vm.expectRevert(FlashArbExecutor.InvalidToken.selector);
        executor.execute(params);
    }

    function test_revertsOnMorphoCallbackFromNonMorpho() public {
        vm.expectRevert(FlashArbExecutor.NotFlashProvider.selector);
        executor.onMorphoFlashLoan(LOAN, "");
    }

    function test_revertsWhenNotProfitable() public {
        v3Router.setRate(address(usdc), address(weth), 10_000);

        vm.expectRevert();
        executor.execute(_params(0, 0));
    }

    function test_revertsForNonKeeper() public {
        vm.prank(alice);
        vm.expectRevert(FlashArbExecutor.NotKeeper.selector);
        executor.execute(_params(0, 0));
    }

    function test_revertsWhenPaused() public {
        executor.setPaused(true);
        vm.expectRevert(FlashArbExecutor.ContractPaused.selector);
        executor.execute(_params(0, 0));
    }

    function test_revertsForUnlistedRouter() public {
        executor.setRouter(address(v3Router), false);
        vm.expectRevert(FlashArbExecutor.InvalidRouter.selector);
        executor.execute(_params(0, 0));
    }

    function test_revertsOnZeroMinOut() public {
        FlashArbExecutor.ArbParams memory params = _params(0, 0);
        params.swaps[1].minAmountOut = 0;
        vm.expectRevert(FlashArbExecutor.ZeroMinOut.selector);
        executor.execute(params);
    }

    function test_revertsOnExpiredDeadline() public {
        FlashArbExecutor.ArbParams memory params = _params(0, 0);
        params.deadline = block.timestamp - 1;
        vm.expectRevert(FlashArbExecutor.Expired.selector);
        executor.execute(params);
    }

    function test_revertsOnWrongCallbackSender() public {
        vm.expectRevert(FlashArbExecutor.NotFlashProvider.selector);
        executor.executeOperation(address(weth), LOAN, 0, address(executor), "");
    }

    function test_sweepIsOwnerOnly() public {
        weth.mint(address(executor), 5e18);

        vm.prank(alice);
        vm.expectRevert();
        executor.sweep(address(weth), alice, 5e18);

        executor.sweep(address(weth), address(this), 5e18);
        assertEq(weth.balanceOf(address(this)), 5e18);
    }

    function test_keeperCannotSweep() public {
        executor.setKeeper(alice);
        weth.mint(address(executor), 5e18);

        vm.prank(alice);
        vm.expectRevert();
        executor.sweep(address(weth), alice, 5e18);
    }

    function test_routerAllowlistOnlyOwner() public {
        vm.prank(alice);
        vm.expectRevert();
        executor.setRouter(address(0xBEEF), true);
    }

    function test_profitRecipientCanBeChanged() public {
        executor.setProfitRecipient(alice);
        executor.execute(_params(0, 0));
        assertEq(weth.balanceOf(alice), 19.5e18);
    }
}
