// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { Script, console2 } from "forge-std/Script.sol";
import { FlashArbExecutor } from "../src/FlashArbExecutor.sol";

/**
 * Deploy the executor and configure the Base allowlist.
 *
 * Required env:
 *   PRIVATE_KEY, AAVE_POOL, MORPHO, BALANCER_VAULT, UNISWAP_V3_ROUTER, SUSHI_V2_ROUTER, AERODROME_ROUTER
 * Optional:
 *   OWNER, KEEPER
 *
 * Example:
 *   forge script script/Deploy.s.sol:Deploy --rpc-url base --broadcast --verify
 */
contract Deploy is Script {
    function run() external returns (FlashArbExecutor executor) {
        address aavePool = vm.envAddress("AAVE_POOL");
        address morpho = vm.envAddress("MORPHO");
        address balancerVault = vm.envAddress("BALANCER_VAULT");
        address uniswapV3Router = vm.envAddress("UNISWAP_V3_ROUTER");
        address sushiRouter = vm.envAddress("SUSHI_V2_ROUTER");
        address aerodromeRouter = vm.envAddress("AERODROME_ROUTER");

        uint256 privateKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(privateKey);
        address owner = vm.envOr("OWNER", deployer);
        address keeper = vm.envOr("KEEPER", deployer);

        vm.startBroadcast(privateKey);

        executor = new FlashArbExecutor(aavePool, morpho, balancerVault);
        executor.setRouter(uniswapV3Router, true);
        executor.setRouter(sushiRouter, true);
        executor.setRouter(aerodromeRouter, true);
        executor.setKeeper(keeper);
        executor.setProfitRecipient(owner);

        if (owner != deployer) {
            executor.transferOwnership(owner);
        }

        vm.stopBroadcast();

        console2.log("FlashArbExecutor:", address(executor));
        console2.log("Owner:", owner);
        console2.log("Keeper:", keeper);
        console2.log("Aave pool:", aavePool);
        console2.log("Morpho:", morpho);
        console2.log("Balancer vault:", balancerVault);
    }
}
