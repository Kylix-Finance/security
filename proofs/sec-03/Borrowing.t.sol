// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.38;

import { DepositTest } from "./Deposit.t.sol";
import { Kylix, Token } from "./Kylix.sol";

contract BorrowingTest is DepositTest {
    function records() private view returns (bytes32) {
        (,,, Kylix.Ledger memory a,) = core.getPool(USDC);
        (,,, Kylix.Ledger memory b,) = core.getPool(USDT);
        return keccak256(abi.encode(a, b, core.getPosition(people[0], USDC), core.getPosition(people[0], USDT),
            snapshot(USDC, people[0]), snapshot(USDT, people[0])));
    }

    function test_borrowLimit() public {
        address owner = people[0];
        deposit(USDC, people[1], 100e6);
        deposit(USDT, owner, 100e6);
        Snapshot memory prior = snapshot(USDC, owner);
        uint256 amount = 100e6 * 75 / 100;
        vm.prank(owner);
        uint256 shares = core.borrow(USDC, amount, type(uint256).max, "", block.timestamp);
        Snapshot memory afterLoan = snapshot(USDC, owner);
        require(afterLoan.wallet - prior.wallet == amount && prior.held - afterLoan.held == amount, "loan transfer");
        require(prior.cash - afterLoan.cash == amount, "loan cash");
        require(shares == amount * 1e18 && core.getPosition(owner, USDC).debtShares == shares, "loan shares");
        Kylix.Risk memory risk = core.accountRisk(owner, "");
        require(risk.borrowLimit == 75e18 && risk.debtHigh == 75e18 && risk.withinBorrowLimit, "capacity");
        bytes32 beforeRequest = records();
        vm.prank(owner);
        (bool ok, bytes memory reason) = address(core).call(
            abi.encodeCall(core.borrow, (USDC, 1e6, type(uint256).max, "", block.timestamp)));
        bytes memory expected = abi.encodeWithSignature("Unhealthy(uint256,uint256)", 76e18, 75e18);
        require(!ok && keccak256(reason) == keccak256(expected), "capacity refusal");
        require(records() == beforeRequest, "records after refusal");
    }

    // On Hub new loans may use at most half of a pool. settingsAreTheLiveOnes compares that share with Hub.
    function test_poolShareLimit() public {
        core.setBorrowUtilizationLimitPpb(USDC, 500_000_000);
        deposit(USDC, people[1], 100e6);
        deposit(USDT, people[0], 100e6);
        vm.prank(people[0]);
        core.borrow(USDC, 50e6, type(uint256).max, "", block.timestamp);
        require(core.getPosition(people[0], USDC).debtShares == 50e24 && core.accountRisk(people[0], "").headroom != 0, "half of the pool");
        bytes32 beforeRequest = records();
        vm.prank(people[0]);
        (bool ok, bytes memory reason) = address(core).call(
            abi.encodeCall(core.borrow, (USDC, 10_000, type(uint256).max, "", block.timestamp)));
        bytes memory expected = abi.encodeWithSignature(
            "BorrowUtilizationExceeded(address,uint256,uint256,uint32)", USDC, 49_990_000, 50_010_000, 500_000_000);
        require(!ok && keccak256(reason) == keccak256(expected), "pool share refusal");
        require(records() == beforeRequest, "records after refusal");
    }
}
