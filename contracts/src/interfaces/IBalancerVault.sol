// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Minimal Balancer V2 Vault interface for single-asset flash loans.
///         The receiver must transfer `amount + fee` back to the Vault inside
///         `receiveFlashLoan`; the Vault verifies its post-loan balance delta.
interface IBalancerVault {
    function flashLoan(
        address recipient,
        address[] calldata tokens,
        uint256[] calldata amounts,
        bytes calldata userData
    ) external;
}
