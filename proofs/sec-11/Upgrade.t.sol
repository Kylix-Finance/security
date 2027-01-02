// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.38;

import { DepositTest } from "./Deposit.t.sol";
import { Kylix, StartProxy, Token, Minimums } from "./Kylix.sol";

interface Upgrade {
    function upgradeToAndCall(address next, bytes calldata data) external;
    function authorities() external view returns (Kylix.Roles memory);
    function guardians() external view returns (address, address);
}

contract UpgradeTest is DepositTest {
    bytes32 constant SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    function loadFile(string memory name) private view returns (bytes memory) {
        return vm.parseBytes(vm.readFile(string.concat("code/", name, ".hex")));
    }

    function oldPool(address a) private {
        core.registerPool(a, identity(a), config(a));
        core.setPoolLimits(a, Kylix.Limits(type(uint128).max, type(uint128).max - 1e18, 10000, 10000, 10000));
        Token(a).mint(address(core), SEED);
        core.configureProtectedSeed(a, SEED, "evidence");
        core.activatePool(a);
    }

    function poolRecord(address a) private view returns (bytes32) {
        (Kylix.Identity memory id, Kylix.Config memory cfg, Kylix.Limits memory caps,
            Kylix.Ledger memory ledger, bool active) = core.getPool(a);
        return keccak256(abi.encode(id, cfg, caps, ledger, active, core.protectedSeedStatus(a),
            core.getPosition(people[0], a), core.getPosition(people[1], a),
            snapshot(a, people[0]), snapshot(a, people[1])));
    }

    function record() private view returns (bytes32) {
        Upgrade u = Upgrade(address(core));
        (address one, address two) = u.guardians();
        return keccak256(abi.encode(poolRecord(USDC), poolRecord(USDT), u.authorities(), one, two));
    }

    function test_fundedUpgrade() public {
        address next = address(uint160(uint256(vm.load(address(core), SLOT))));
        address[10] memory modules = abi.decode(loadFile("previous"), (address[10]));
        for (uint256 i; i < modules.length; ++i) {
            vm.etch(modules[i], loadFile(string.concat("previous-", vm.toString(i))));
        }
        address old = abi.decode(loadFile("old"), (address));
        core = Kylix(address(new StartProxy(old, abi.encodeCall(Kylix.initializeWithGuardians, (
            Kylix.Roles(address(this), address(0x6A), address(0xC0), TREASURY),
            Kylix.Bounds(4, 4, 4, 4, 4096, 14400), ROUTER, 14400, address(0x6B)
        )))));
        vm.etch(address(core), loadFile("proxy"));
        require(old != next && vm.load(address(core), SLOT) == bytes32(uint256(uint160(old))), "old implementation");
        core.bindMinimumBalanceAdapter(address(new Minimums()));
        oldPool(USDC);
        oldPool(USDT);
        deposit(USDC, people[0], 100e6);
        deposit(USDT, people[1], 100e6);
        vm.prank(people[0]);
        core.borrow(USDT, 30e6, type(uint256).max, "", block.timestamp);
        require(core.getPosition(people[0], USDT).debtShares == 30e6 * 1e18, "funded debt");
        bytes32 beforeUpgrade = record();
        Upgrade(address(core)).upgradeToAndCall(next, "");
        require(vm.load(address(core), SLOT) == bytes32(uint256(uint160(next))), "new implementation");
        require(record() == beforeUpgrade, "accounting or settings changed");
        // The share of a pool that may be lent is new. It starts at zero, so there are no new loans until governance sets it.
        require(core.borrowUtilizationLimitPpb(USDC) == 0 && core.borrowUtilizationLimitPpb(USDT) == 0, "the new limit starts at zero");
        vm.prank(people[0]);
        (bool ok, bytes memory reason) = address(core).call(
            abi.encodeCall(core.borrow, (USDT, 10_000, type(uint256).max, "", block.timestamp)));
        bytes memory expected = abi.encodeWithSignature(
            "BorrowUtilizationExceeded(address,uint256,uint256,uint32)", USDT, 69_990_000, 30_010_000, 0);
        require(!ok && keccak256(reason) == keccak256(expected), "a new loan must be refused");
        require(record() == beforeUpgrade, "records after the refusal");
    }
}
