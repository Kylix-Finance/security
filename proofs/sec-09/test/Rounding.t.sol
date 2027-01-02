// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.38;

import { Kylix, Router, Vm, StartProxy, Token, Prices, Minimums } from "./Kylix.sol";

/// SEC-09: rounding stays within approved asset precision, and remainders are accounted for.
/// Runs the contract code that is live on Polkadot Hub, with invented accounts, amounts and prices.
/// Every expected amount, share and total is calculated here again. The one exception is the yearly interest rate:
/// the test takes the rate that Kylix chooses, checks its limits, and calculates the interest from it.
contract RoundingTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant Q = 1e36; // shares * index / Q = the smallest units of an asset
    address constant USDC = 0x0000053900000000000000000000000001200000;
    address constant USDT = 0x000007c000000000000000000000000001200000;
    address constant DOT = address(0);
    uint256 constant SEED = 10_000; // Kylix must always hold this on top of its cash, for USDC and USDt
    // The largest share of a pool that may be lent. Kylix accepts nothing higher. On Hub it is 50%.
    uint32 constant OPEN = 999_999_999;
    address constant ROUTER = 0x1c1d781d7C810D1864A178191CCaCa586C67745b;
    address constant LIQUIDATOR = address(0x11C1);
    address constant TREASURY = address(0x777);

    enum Did {
        Supply, Borrow, Repay, RepayAll, Withdraw, WithdrawAll, CloseDeposit, Interest, CollectReserves, AddCapital,
        Liquidate, LiquidateDust, LiquidateTerminal, AbsorbDebt, RedeemClaim, CloseClaim, SupplierLoss, SecondCollateral, SecondLoan, SameAssetClaim, OldClaimInLoss, RedeemWholeClaim, RepayCoversAll, LiquidateWholeLoan,
        LiquidateAllCollateral, RefuseDeposit, RefuseClaim, WithdrawAllWithLoan, ChangeReserveShare, ChangeRate
    }

    event log_named_string(string key, string value);

    Kylix core;
    Prices push;
    Prices pull;
    address[3] assets = [USDC, USDT, DOT];
    address[4] people = [address(0xA1), address(0xA2), address(0xA3), address(0xA4)];
    mapping(Did => mapping(address => uint256)) did;
    mapping(Did => mapping(address => uint256)) took; // the same for liquidations, by the asset of the collateral
    uint256 nextBorrower = 0x1000000;
    uint256 random;

    // The test's own record of who owns what: asset, person.
    struct Own { uint256 deposit; uint256 debt; uint256 claim; }
    mapping(address => mapping(address => Own)) own;
    mapping(address => mapping(address => uint256)) purse; // what each wallet must hold: asset, person
    address visitor; // the temporary account in use
    mapping(address => uint256) rate; // the yearly rate that Kylix last chose
    mapping(address => uint256) saved; // when each pool last saved its interest
    mapping(address => bool) waiting; // interest was calculated, but not saved yet
    mapping(address => bytes32) book; // the last state of each pool that this test has checked

    // Totals of one pool after interest up to now, and what the pool really holds.
    struct Pool { Kylix.Ledger l; uint256 debt; uint256 owed; uint256 held; }

    // ---------------------------------------------------------------- the live code with the live settings

    function setUp() public {
        string[11] memory names = ["administration", "claims", "math", "operations", "preferences", "risk-configuration", "settlement", "settlement-math", "implementation", "router", "proxy"];
        address[10] memory where = [
            0xB6c123c9190331C349cf8A38648C640Ed9BC6df3, 0xC61B77315CB92cEFB0B191ebD75E3109f299Ab4b, 0x27DDb8D7eE6958Baff0EedfB9C7C97f50b773964,
            0xD67cCDC51BFf4FE377B46ba45A4242aB220bD786, 0x92e56802c51e52d5979fAB2a86184dA41b2CfBdC, 0xC0EaFa7F9742681E841d832961eDbbc78889BdFD,
            0x3337971E0c9A726f15dD14165b5164D407fb4BdF, 0x23BDb356619c97F8C795Cd2f64a32B3D3F55eA99, 0xb5e080bBF28CA0C9A477A66c3c42B49a8E41BD42, ROUTER
        ];
        for (uint256 i; i < 10; ++i) vm.etch(where[i], code(names[i]));
        vm.warp(1_800_000_000);
        vm.store(ROUTER, 0, bytes32(uint256(uint160(address(this))))); // this test governs its own copy
        core = Kylix(address(new StartProxy(where[8], abi.encodeCall(Kylix.initializeWithGuardians, (
            Kylix.Roles(address(this), address(0x6A), address(0xC0), TREASURY), Kylix.Bounds(4, 4, 4, 4, 4096, 14400), ROUTER, 14400, address(0x6B)
        )))));
        vm.etch(address(core), code(names[10]));

        push = new Prices();
        pull = new Prices();
        Token token = new Token();
        vm.etch(USDC, address(token).code);
        vm.etch(USDT, address(token).code);
        core.bindMinimumBalanceAdapter(address(new Minimums()));
        for (uint256 i; i < 3; ++i) {
            address a = assets[i];
            price(a, normal(a));
            Router(ROUTER).setAssetConfig(a, address(push), address(pull), 12, 5, a == DOT ? 20_000 : 5000);
            core.registerPool(a, identity(a), config(a));
            core.setPoolLimits(a, limits(a));
            if (a != DOT) {
                Token(a).mint(address(core), SEED);
                core.configureProtectedSeed(a, SEED, "evidence");
            }
            core.activatePool(a);
            core.setBorrowUtilizationLimitPpb(a, OPEN);
            saved[a] = block.timestamp;
            Kylix.Ledger memory l = stored(a).l;
            require(l.borrowIndex == 1e18 && l.supplyIndex == 1e18 && l.cash + l.reserves + l.buffer + l.debtShares + l.supplyShares == 0, "a new pool is not empty");
            book[a] = keccak256(abi.encode(l));
        }
    }

    /// The settings used here are the ones on Hub. The files hold what the live contracts answered.
    /// The caps are left out: Kylix changes them, and here they are open so that every operation can run.
    /// The share of a pool that may be lent is also open here. SEC-03 tests the 50% that Hub uses.
    function test_settingsAreTheLiveOnes() public view {
        string[3] memory names = ["usdc", "usdt", "dot"];
        for (uint256 i; i < 3; ++i) {
            address a = assets[i];
            (Kylix.Identity memory x, Kylix.Config memory y, Kylix.Limits memory z,,) =
                abi.decode(code(string.concat("pool-", names[i])), (Kylix.Identity, Kylix.Config, Kylix.Limits, Kylix.Ledger, bool));
            require(keccak256(abi.encode(x, y)) == keccak256(abi.encode(identity(a), config(a))), "Kylix changed a pool setting");
            require(abi.decode(code(string.concat("seed-", names[i])), (uint256)) == (a == DOT ? 0 : SEED), "Kylix changed the amount it always keeps");
            require(abi.decode(code(string.concat("dust-", names[i])), (uint256)) == 0, "Kylix now treats small deposits as worthless");
            require(z.minSupplyRaw == least(a) && z.minBorrowRaw == least(a) && z.minWithdrawRaw == least(a), "Kylix changed a minimum");
            require(abi.decode(code(string.concat("share-", names[i])), (uint256)) == 500_000_000, "Kylix changed the share of a pool that may be lent");
        }
    }

    function code(string memory name) private view returns (bytes memory) {
        return vm.parseBytes(vm.readFile(string.concat("code/", name, ".hex")));
    }

    function identity(address a) public pure returns (Kylix.Identity memory) {
        return a == DOT ? Kylix.Identity(3, 18, 1e8) : Kylix.Identity(a == USDC ? 1 : 2, 6, 1);
    }

    /// These are the settings on Hub. run.mjs compares them with the live contract.
    function config(address a) public pure returns (Kylix.Config memory) {
        return Kylix.Config(
            Kylix.Curve(52e15, 30e15, 800e15, 800e15), a == DOT ? 650_000_000 : 750_000_000, a == DOT ? 750_000_000 : 800_000_000,
            100_000_000, 500_000, 80_000, 95e16, 1e18, 1e18, 1e9, type(uint128).max, type(uint128).max - 1e18
        );
    }

    function normal(address a) private pure returns (uint256) { return a == DOT ? 55e16 : 1e18; }
    function price(address a, uint256 value) private { push.set(a, value); pull.set(a, value); }
    function step_(address a) private pure returns (uint256) { return a == DOT ? 1e8 : 1; } // the smallest amount that can be sent
    function one(address a) private pure returns (uint256) { return a == DOT ? 1e18 : 1e6; }
    function least(address a) private pure returns (uint256) { return a == DOT ? 1e16 : 10_000; }

    // ---------------------------------------------------------------- independent arithmetic

    function floor(uint256 a, uint256 b, uint256 d) private pure returns (uint256) {
        unchecked {
            uint256 x = a * b;
            if (a == 0 || x / a == b) return x / d;
        }
        // Split a so that no product overflows. Every value here stays far below these limits.
        return a / d * b + a % d * b / d;
    }

    function ceil(uint256 a, uint256 b, uint256 d) private pure returns (uint256) {
        uint256 down = floor(a, b, d);
        return mulmod(a, b, d) == 0 ? down : down + 1;
    }

    function owed(uint256 shares, Kylix.Ledger memory l) private pure returns (uint256) { return floor(shares, l.supplyIndex, Q); }
    function debt(uint256 shares, Kylix.Ledger memory l) private pure returns (uint256) { return ceil(shares, l.borrowIndex, Q); }

    /// The state that Kylix would use for the next operation: stored totals plus interest up to now.
    function look(address a) private returns (Pool memory p) {
        Kylix.Projection memory k = core.projectPool(a);
        p = fill(a, k.projected);
        Pool memory was = stored(a);
        require(keccak256(abi.encode(was.l)) == book[a], "a pool changed without a reason");
        require(was.l.accruedAt == saved[a], "Kylix has the wrong time for the last interest");
        if (saved[a] == block.timestamp || was.debt == 0) {
            require(p.l.borrowIndex == was.l.borrowIndex && p.l.supplyIndex == was.l.supplyIndex && p.l.reserves == was.l.reserves && p.l.buffer == was.l.buffer, "interest without time or loans");
        } else {
            interest(a, was, p, k.sampledRate);
        }
        require(p.l.exhausted == was.l.exhausted && p.l.terminal == was.l.terminal, "interest changed the status of a pool");
        require(p.l.cash == was.l.cash && p.l.supplyShares == was.l.supplyShares && p.l.debtShares == was.l.debtShares, "interest moved money");
    }

    /// e^x for x below 2, with 36 decimals.
    function exp(uint256 x) private pure returns (uint256 sum) {
        require(x < 2 * Q, "time step too long for this test");
        uint256 term = Q;
        for (uint256 i = 1; term != 0; ++i) { sum += term; term = term * x / Q / i; }
    }

    /// Interest is split into reserves, suppliers and buffer. Nothing is created or lost.
    function interest(address a, Pool memory was, Pool memory now_, uint256 yearly) private {
        rate[a] = yearly;
        require(yearly >= 30e15 && yearly <= 800e15, "the yearly rate is outside 3% to 80%");
        uint256 index = floor(was.l.borrowIndex, exp(yearly * (block.timestamp - saved[a]) * 1e18 / 31_557_600), Q);
        // The approved limit for the calculation itself: 2 parts in 10^18.
        uint256 off = index > now_.l.borrowIndex ? index - now_.l.borrowIndex : now_.l.borrowIndex - index;
        require(off <= 2 + index / 5e17, "borrowers pay the wrong interest");
        uint256 earned = now_.debt - was.debt;
        uint256 cut = earned / 10; // the reserve factor is 10%
        require(now_.l.reserves == was.l.reserves + cut, "reserves receive 10%, rounded down");
        uint256 share = was.owed == 0 ? 0 : floor(earned - cut, was.owed, was.owed + was.l.reserves + was.l.buffer);
        uint256 credited = now_.owed - was.owed;
        uint256 grown = was.l.supplyIndex + (share == 0 ? 0 : floor(share, Q, was.l.supplyShares));
        require(now_.l.supplyIndex == grown, "lenders receive the wrong interest");
        near(share, credited, 1 + was.l.supplyShares / Q);
        require(now_.l.buffer == was.l.buffer + (earned - cut - credited), "undistributed interest is not in the buffer");
        waiting[a] = earned != 0;
    }

    /// The pool after an operation, which must have saved the interest up to now.
    function saves(address a) private returns (Pool memory p) {
        p = stored(a);
        require(p.l.accruedAt == block.timestamp, "the interest was not saved");
        saved[a] = block.timestamp;
        book[a] = keccak256(abi.encode(p.l)); // the caller compares it with the calculated state
        if (waiting[a]) done(Did.Interest, a);
        waiting[a] = false;
    }

    function stored(address a) private view returns (Pool memory p) {
        (,,, Kylix.Ledger memory l,) = core.getPool(a);
        return fill(a, l);
    }

    function fill(address a, Kylix.Ledger memory l) private view returns (Pool memory p) {
        p.l = l;
        p.debt = debt(l.debtShares, l);
        p.owed = owed(l.supplyShares, l);
        p.held = a == DOT ? address(core).balance : Token(a).balanceOf(address(core)) - SEED;
        require(l.cash + p.debt == p.owed + l.reserves + l.buffer, "the pool does not add up");
        require(p.held == l.cash, "the pool does not hold its cash");
        require(l.cash % step_(a) == 0, "cash is not a whole number of transferable units");
    }

    // ---------------------------------------------------------------- one random step

    function draw(uint256 below) private returns (uint256) {
        random = uint256(keccak256(abi.encode(random)));
        return random % below;
    }

    /// From the smallest allowed amount up to about 10 million times that, in transferable units.
    function amount(address a) private returns (uint256 x) {
        x = least(a) * 10 ** draw(8);
        x += draw(x);
        x -= x % step_(a);
    }

    function min(uint256 a, uint256 b) private pure returns (uint256) { return a < b ? a : b; }

    /// A separate call for each step keeps the memory of a long history small.
    function step() external {
        require(msg.sender == address(this), "only the test");
        address a = assets[draw(3)];
        address who = people[draw(4)];
        uint256 kind = draw(20);
        if (kind < 3) supply(a, who, amount(a));
        else if (kind < 5) borrow(a, who, amount(a));
        else if (kind == 5) repay(a, who, 1 + draw(99), false);
        else if (kind == 6) repay(a, who, 0, true);
        else if (kind == 7) withdraw(a, who, amount(a), false);
        else if (kind == 8) withdraw(a, who, 0, true);
        else if (kind == 9) closeDeposit(a);
        else if (kind == 10) wait_(1 + draw(30 days));
        else if (kind == 11) collect(a, draw(2) == 0 ? type(uint128).max : look(a).l.reserves * draw(100) / 100);
        else if (kind == 12) addCapital(a, step_(a) * (1 + draw(100)));
        else if (kind == 13) changeSettings(a);
        else if (kind == 14) withdrawWithLoan(a, assets[draw(3)]);
        else liquidation(a, assets[draw(3)], [0, 0, 0, 1, 2, 3, 4][draw(7)]);
        totals();
    }

    function pay(address a, address who, uint256 x) private returns (uint256 value) {
        purse[a][who] += x;
        if (a == DOT) { vm.deal(who, who.balance + x); return x; }
        Token(a).mint(who, x);
    }

    function wallet(address a, address who) private view returns (uint256) { return a == DOT ? who.balance : Token(a).balanceOf(who); }

    /// `lost` is what the person gave up beyond the exact amount. It must be at most one unit, and it must be in the buffer.
    function remainder(address a, Pool memory was, Pool memory now_, uint256 lost, uint256 limit) private pure {
        require(lost <= limit, "a remainder is larger than one transferable unit");
        require(now_.l.buffer == was.l.buffer + lost, "a remainder is not in the buffer");
        require(now_.l.reserves == was.l.reserves, "rounding changed the reserves");
        require(now_.l.borrowIndex == was.l.borrowIndex && now_.l.supplyIndex == was.l.supplyIndex && now_.l.exhausted == was.l.exhausted && now_.l.terminal == was.l.terminal, "rounding changed another person's balance");
        require(now_.l.cash % step_(a) == 0, "an amount is not transferable");
    }

    function supply(address a, address who, uint256 x) private {
        Pool memory was = look(a);
        uint256 mine = own[a][who].deposit;
        uint256 had = wallet(a, who);
        uint256 value = pay(a, who, x);
        vm.prank(who);
        uint256 minted = core.supply{ value: value }(a, x, 1, block.timestamp);
        Pool memory now_ = saves(a);
        require(now_.l.cash == was.l.cash + x, "supply cash");
        require(minted == floor(x, Q, was.l.supplyIndex), "supply shares must round down");
        require(wallet(a, who) == had, "the depositor paid another amount");
        require(now_.l.supplyShares == was.l.supplyShares + minted, "supply shares");
        own[a][who].deposit += minted;
        purse[a][who] -= x;
        check(a, who);
        near(x, owed(mine + minted, now_.l) - owed(mine, now_.l), 1);
        remainder(a, was, now_, x - (now_.owed - was.owed), 1);
        done(Did.Supply, a);
    }

    /// Kylix must agree with the test's own record of this person.
    function check(address a, address who) private view {
        Kylix.Position memory x = core.getPosition(who, a);
        Own memory y = own[a][who];
        require(wallet(a, who) == purse[a][who], "somebody's wallet is wrong");
        require(x.depositShares == y.deposit && x.debtShares == y.debt && x.claimShares == y.claim, "somebody's shares are wrong");
    }

    /// `more` may exceed `less` by at most `limit`, and must never be smaller.
    function near(uint256 more, uint256 less, uint256 limit) private pure {
        require(more >= less && more - less <= limit, "a person's own rounding is larger than allowed");
    }

    function room(address a, address who) private view returns (uint256) {
        Kylix.Risk memory r = core.accountRisk(who, "");
        if (!r.withinBorrowLimit) return 0;
        return floor((r.borrowLimit - r.debtHigh) * 9 / 10, one(a), push.price(a));
    }

    /// What Kylix may still lend from this pool. One unit less, because the new debt can round up.
    function lendable(Pool memory p) private pure returns (uint256) {
        uint256 most = floor(p.l.cash + p.debt, OPEN, 1e9);
        return most > p.debt + 1 ? most - p.debt - 1 : 0;
    }

    /// An account may owe one asset at a time. A loan in another asset must be refused, and nothing may change.
    function refuseSecond(address a, address who, uint256 x, Pool memory was) private {
        vm.prank(who);
        (bool ok, bytes memory why) = address(core).call(abi.encodeCall(core.borrow, (a, x, type(uint256).max, "", block.timestamp)));
        require(!ok && keccak256(why) == keccak256(abi.encodeWithSignature("OutstandingDebt(address)", who)), "a second loan must be refused");
        require(keccak256(abi.encode(was)) == keccak256(abi.encode(look(a))), "a refused loan changed the pool");
        for (uint256 i; i < 3; ++i) check(assets[i], who);
        done(Did.SecondLoan, a);
    }

    function borrow(address a, address who, uint256 x) private returns (bool) {
        Pool memory was = look(a);
        x = min(x, min(lendable(was), room(a, who)));
        x -= x % step_(a);
        if (x < least(a)) return false;
        for (uint256 i; i < 3; ++i) if (assets[i] != a && own[assets[i]][who].debt != 0) { refuseSecond(a, who, x, was); return false; }
        uint256 mine = own[a][who].debt;
        uint256 had = wallet(a, who);
        vm.prank(who);
        uint256 minted = core.borrow(a, x, type(uint256).max, "", block.timestamp);
        Pool memory now_ = saves(a);
        require(wallet(a, who) == had + x && now_.l.cash == was.l.cash - x, "borrow cash");
        require(minted == ceil(x, Q, was.l.borrowIndex), "debt shares must round up");
        require(now_.l.debtShares == was.l.debtShares + minted, "debt shares");
        own[a][who].debt += minted;
        purse[a][who] += x;
        check(a, who);
        near(debt(mine + minted, now_.l) - debt(mine, now_.l), x, 1);
        remainder(a, was, now_, now_.debt - was.debt - x, 1);
        done(Did.Borrow, a);
        return true;
    }

    function done(Did what, address a) private { ++did[what][a]; }

    /// Repays `percent` of the loan, or all of it with an offer that can be too high.
    function repay(address a, address who, uint256 percent, bool all) private {
        uint256 mine = own[a][who].debt;
        if (mine == 0) return;
        Pool memory was = look(a);
        uint256 unit = step_(a);
        uint256 full = up(debt(mine, was.l), unit);
        uint256 x = all ? full + draw(3) * unit : full * percent / 100 / unit * unit;
        if (x == 0) return;
        (uint256 paid, uint256 burned) = sendRepayment(a, who, x, all);
        require(burned == (x >= full ? mine : floor(x, Q, was.l.borrowIndex)), "repaid shares must round down");
        require(paid == up(debt(burned, was.l), unit) && paid <= x, "the repayment is not the smallest possible one");
        repaid(a, was, mine, burned, paid);
        own[a][who].debt = mine - burned;
        purse[a][who] -= paid;
        check(a, who);
        done(burned < mine ? Did.Repay : all ? Did.RepayAll : Did.RepayCoversAll, a);
    }

    function sendRepayment(address a, address who, uint256 x, bool all) private returns (uint256 paid, uint256 burned) {
        uint256 value = pay(a, who, x);
        uint256 had = wallet(a, who);
        vm.prank(who);
        (paid, burned) = all ? core.repayAll{ value: value }(a, x, block.timestamp) : core.repay{ value: value }(a, x, block.timestamp);
        require(had - wallet(a, who) == paid, "the borrower paid another amount");
    }

    function repaid(address a, Pool memory was, uint256 mine, uint256 burned, uint256 paid) private {
        Pool memory now_ = saves(a);
        require(now_.l.cash == was.l.cash + paid && now_.l.debtShares == was.l.debtShares - burned, "repayment totals");
        near(paid, debt(mine, was.l) - debt(mine - burned, was.l), step_(a));
        remainder(a, was, now_, paid - (was.debt - now_.debt), step_(a));
    }

    function up(uint256 x, uint256 unit) private pure returns (uint256) { return (x + unit - 1) / unit * unit; }

    function withdraw(address a, address who, uint256 x, bool all) private returns (bool) {
        Pool memory was = look(a);
        Kylix.Position memory p = core.getPosition(who, a);
        uint256 unit = step_(a);
        check(a, who);
        uint256 most = owed(p.depositShares, was.l) / unit * unit;
        Kylix.Risk memory r = core.accountRisk(who, "");
        bool indebted = r.debtHigh != 0 && !p.collateralDisabled;
        if (all && (most == 0 || most > was.l.cash)) return false;
        // With a loan, everything can go only if the other collateral is enough.
        if (all && indebted && (!r.withinBorrowLimit || r.borrowLimit - r.debtHigh < usd(a, most + step_(a)) * config(a).collateralFactorPpb / 1e9 + 1e12)) return false;
        if (!all) {
            x = min(x, min(most, was.l.cash));
            if (indebted) x = min(x, r.withinBorrowLimit ? floor(room(a, who), 1e9, config(a).collateralFactorPpb) : 0);
            x -= x % unit;
            if (x < least(a)) return false;
        }
        uint256 had = wallet(a, who);
        uint256 burned;
        vm.prank(who);
        if (all) (x, burned) = core.withdrawAll(a, 1, block.timestamp, "");
        else burned = core.withdraw(a, x, block.timestamp, "");
        require(burned == (all ? p.depositShares : ceil(x, Q, was.l.supplyIndex)), "withdrawn shares must round up");
        if (all) require(x == most, "the whole balance rounds down to a transferable amount");
        require(wallet(a, who) == had + x, "withdrawal cash");
        own[a][who].deposit -= burned;
        purse[a][who] += x;
        check(a, who);
        _paidOut(a, was, p.depositShares, burned, x, all ? unit : 1);
        done(!all ? Did.Withdraw : indebted ? Did.WithdrawAllWithLoan : Did.WithdrawAll, a);
        return true;
    }

    function _paidOut(address a, Pool memory was, uint256 mine, uint256 burned, uint256 x, uint256 limit) private {
        Pool memory now_ = saves(a);
        require(now_.l.cash == was.l.cash - x && now_.l.supplyShares == was.l.supplyShares - burned, "payout totals");
        near(owed(mine, now_.l) - owed(mine - burned, now_.l), x, limit);
        remainder(a, was, now_, was.owed - now_.owed - x, limit);
    }

    /// A visitor deposits, earns, withdraws every transferable unit, then closes the rest. It is worth less than one unit.
    function closeDeposit(address a) private {
        address who = address(uint160(nextBorrower++));
        visitor = who;
        supply(a, who, amount(a) * 10);
        wait_(1 + draw(3 days));
        Pool memory was = look(a);
        uint256 x = owed(own[a][who].deposit, was.l);
        x -= x % step_(a);
        if (x > was.l.cash) supply(a, people[2], x);
        refuse(a, who, 0);
        if (draw(3) == 0) {
            // Leave one transferable unit. It is money, so Kylix must not close it, and the visitor must get it.
            require(withdraw(a, who, x - step_(a), false), "a visitor could not withdraw");
            if (owed(own[a][who].deposit, look(a).l) >= step_(a)) refuse(a, who, 0);
            takeOut(a, who);
            return;
        }
        require(withdraw(a, who, x, false), "a visitor could not withdraw");
        was = look(a);
        uint256 mine = own[a][who].deposit;
        if (mine == 0) return; // nothing was left
        require(owed(mine, was.l) < step_(a), "more than one unit was left");
        closeLeftover(a, who, 0, mine);
        own[a][who].deposit = 0;
        check(a, who);
        _paidOut(a, was, mine, mine, 0, step_(a));
        done(Did.CloseDeposit, a);
    }

    /// Closes all shares. The owner gets nothing, and nothing leaves the wallet.
    function closeLeftover(address a, address who, uint8 kind, uint256 mine) private {
        uint256[3] memory had;
        for (uint256 i; i < 3; ++i) had[i] = wallet(assets[i], who);
        vm.prank(who);
        require(core.closeDustPosition(a, kind) == mine, "not all shares were closed");
        for (uint256 i; i < 3; ++i) require(wallet(assets[i], who) == had[i], "closing a leftover changed the wallet");
    }

    /// A visitor has two collaterals and a small loan, and takes all of one collateral out.
    function withdrawWithLoan(address a, address b) private {
        if (a == b) return;
        address who = address(uint160(nextBorrower++));
        visitor = who;
        address d = address(uint160(USDC) ^ uint160(USDT) ^ uint160(a) ^ uint160(b));
        supply(a, who, amount(a) * 10);
        supply(b, who, 100 * one(b) + amount(b));
        if (look(d).l.cash < one(d)) supply(d, people[1], 10 * one(d));
        require(borrow(d, who, least(d) * (1 + draw(20))), "the small loan was refused");
        wait_(1 + draw(3 days));
        uint256 x = owed(own[a][who].deposit, look(a).l);
        x -= x % step_(a);
        if (x > look(a).l.cash) supply(a, people[2], x + least(a));
        require(withdraw(a, who, 0, true), "a collateral that is not needed could not leave");
        repay(d, who, 0, true);
        for (uint256 i; i < 3; ++i) goodbye(assets[i], who);
    }

    /// Closing pays nothing, so Kylix must refuse it for everything that is worth one transferable unit or more.
    function refuse(address a, address who, uint8 kind) private {
        uint256 worth = owed(kind == 0 ? own[a][who].deposit : own[a][who].claim, look(a).l);
        require(worth >= step_(a), "the test refuses the wrong amount");
        vm.prank(who);
        (bool ok, bytes memory why) = address(core).call(abi.encodeCall(Kylix.closeDustPosition, (a, kind)));
        require(!ok && bytes4(why) == bytes4(keccak256("PositionNotDust(uint256)")), "Kylix closes a balance that can be paid out");
        look(a); // nothing may have changed
        check(a, who);
        if (worth < 2 * step_(a)) done(kind == 0 ? Did.RefuseDeposit : Did.RefuseClaim, a);
    }

    /// Kylix saves the interest up to now with the old settings before it changes them. Here, the settings change and change back.
    function changeSettings(address a) private {
        wait_(1 hours + draw(1 days));
        Pool memory was = look(a);
        uint256 earned = was.debt - stored(a).debt;
        Kylix.Ledger[3] memory all;
        for (uint256 i; i < 3; ++i) all[i] = look(assets[i]).l;
        Kylix.Config memory other = config(a);
        bool share = draw(2) == 0;
        // Another reserve share, or 80% a year at every moment. Kylix must not use it for the time that has passed.
        if (share) other.reserveFactorPpb = 200_000_000;
        else other.rateModel = Kylix.Curve(800e15, 800e15, 800e15, 800e15);
        bool different = share ? earned >= 10 : earned != 0 && rate[a] < 700e15;
        for (uint256 i; i < 2; ++i) {
            Kylix.Config memory next = i == 0 ? other : config(a);
            if (share) core.setReserveFactor(a, next.reserveFactorPpb);
            else core.setRateModel(a, next.rateModel);
            same(was.l, saves(a).l);
            for (uint256 j; j < 3; ++j) {
                unchanged(assets[j], assets[j] == a ? next : config(assets[j]));
                same(all[j], look(assets[j]).l); // interest up to now, as before
            }
        }
        if (different) done(share ? Did.ChangeReserveShare : Did.ChangeRate, a);
    }

    /// Everything that is not money: the settings, the minimums, the caps, and whether the pool is active.
    function unchanged(address a, Kylix.Config memory want) private view {
        (Kylix.Identity memory x, Kylix.Config memory y, Kylix.Limits memory z,, bool active) = core.getPool(a);
        Kylix.Limits memory open = limits(a);
        require(active && keccak256(abi.encode(x, y, z)) == keccak256(abi.encode(identity(a), want, open)), "a setting changed");
        require(core.protectedSeedStatus(a) == (a == DOT ? 0 : SEED) && core.unpricedDustRaw(a) == 0, "the amount to keep or the limit for worthless deposits changed");
    }

    function limits(address a) private pure returns (Kylix.Limits memory) {
        return Kylix.Limits(type(uint128).max, type(uint128).max - 1e18, least(a), least(a), least(a));
    }

    function wait_(uint256 time) private { vm.warp(vm.getBlockTimestamp() + time); }

    /// Collects at most `most`. The amount is exact, and never more than the reserves or the cash.
    function collect(address a, uint256 most) private {
        Pool memory was = look(a);
        uint256 x = min(most, min(was.l.reserves, was.l.cash));
        x -= x % step_(a);
        if (x == 0) return;
        uint256 had = wallet(a, TREASURY);
        require(core.collectReserves(a, most) == x && wallet(a, TREASURY) == had + x, "collected amount rounds down");
        purse[a][TREASURY] += x;
        Pool memory now_ = saves(a);
        was.l.cash -= x;
        was.l.reserves -= x;
        same(was.l, now_.l);
        done(Did.CollectReserves, a);
    }

    function addCapital(address a, uint256 x) private {
        Pool memory was = look(a);
        uint256 had = wallet(a, people[0]);
        uint256 value = pay(a, people[0], x);
        vm.prank(people[0]);
        core.recapitalize{ value: value }(a, x);
        purse[a][people[0]] -= x;
        require(wallet(a, people[0]) == had, "capital paid");
        Pool memory now_ = saves(a);
        require(now_.l.cash == was.l.cash + x && now_.owed == was.owed, "capital is exact");
        remainder(a, was, now_, x, x);
        done(Did.AddCapital, a);
    }

    // ---------------------------------------------------------------- liquidations and losses

    /// One liquidation or write-off. `d` is the repaid loan and `c` the collateral that falls in price.
    struct Case {
        address who; address d; address c;
        uint256 paid; uint256 burned; uint256 budget; // of the loan in d
        bool collaterals; // more than one
        bool closed; // no collateral remains, so every remaining loan becomes a loss
        uint256[3] claims; // collateral that the liquidator must receive
        Pool[3] was;
    }

    /// What Kylix reports about the last liquidation. Every number must be the calculated one.
    struct Receipt {
        bool exists; bool poolDebt; bool losses; // which numbers it holds
        uint256 paid; uint256 burned; uint256 removed; uint256 poolRemoved; bool badDebt; uint256 first; uint256 firstRemoved;
        uint256[3] claims; uint256[3] raw; uint256[3] lost; uint256[3] individual; uint256[3] total; uint256[3] buffer; uint256[3] reserves; uint256[3] lenders; uint256[3] extra;
    }
    Receipt receipt;

    function liquidate(Case memory k, uint256 value, address c) private {
        vm.prank(LIQUIDATOR);
        Kylix.Liquidation memory r = core.liquidate{ value: value }(k.who, k.d, c, k.burned, k.budget, 0, "", block.timestamp);
        (receipt.exists, receipt.paid, receipt.burned, receipt.removed, receipt.badDebt) = (true, r.paid, r.burned, r.debtRemoved, r.badDebt);
        (receipt.claims[indexOf(c)], receipt.raw[indexOf(c)]) = (r.claimShares, r.claimRaw);
    }

    /// Each entry of a receipt names one of the three assets and is not empty.
    function entry(address a, uint256 shares) private view returns (uint256 i) {
        i = indexOf(a);
        require(a == assets[i] && shares != 0, "the receipt has a strange entry");
    }

    function keep(Kylix.DustResult memory r) private {
        (receipt.exists, receipt.poolDebt, receipt.paid, receipt.burned, receipt.removed, receipt.badDebt) = (true, true, r.paid, r.burned, r.debtRemoved, r.badDebt);
        receipt.poolRemoved = r.poolDebtRemoved;
        for (uint256 i; i < r.claims.length; ++i) {
            uint256 j = entry(r.claims[i].asset, r.claims[i].shares);
            require(receipt.claims[j] == 0, "the receipt names a collateral twice");
            (receipt.claims[j], receipt.raw[j]) = (r.claims[i].shares, r.claims[i].raw);
        }
    }

    function keep(Kylix.TerminalResult memory r) private {
        keep(Kylix.DustResult(r.id, r.paid, r.firstBurned + r.secondBurned, r.firstRemoved + r.secondRemoved, r.poolDebtRemoved, 0, r.badDebt, r.claims));
        (receipt.losses, receipt.first, receipt.firstRemoved) = (true, r.firstBurned, r.firstRemoved);
        for (uint256 i; i < r.losses.length; ++i) {
            uint256 j = entry(r.losses[i].asset, r.losses[i].shares);
            require(receipt.lost[j] == 0, "the receipt names a loss twice");
            (receipt.lost[j], receipt.buffer[j], receipt.reserves[j]) = (r.losses[i].shares, r.losses[i].buffer, r.losses[i].reserves);
            (receipt.individual[j], receipt.total[j]) = (r.losses[i].individual, r.losses[i].total);
            (receipt.lenders[j], receipt.extra[j]) = (r.losses[i].lenders, r.losses[i].extra);
        }
    }

    /// Compares the receipt with the calculation, before any loss is counted.
    function reported(Case memory k, address a, Pool memory p, uint256 mine, uint256 burned) private view {
        if (!receipt.exists) return;
        require(receipt.claims[indexOf(a)] == k.claims[indexOf(a)], "the receipt has the wrong collateral");
        if (a != k.d) return;
        require(receipt.burned == burned && receipt.paid == up(debt(burned, p.l), step_(a)), "the receipt has the wrong payment");
        require(receipt.removed == debt(mine, p.l) - debt(mine - burned, p.l), "the receipt has the wrong debt");
        if (receipt.losses) require(receipt.first == mine / 10 && receipt.firstRemoved == debt(mine, p.l) - debt(mine - receipt.first, p.l), "the receipt has the wrong first part");
        if (receipt.poolDebt) require(receipt.poolRemoved == p.debt - debt(p.l.debtShares - burned, p.l), "the receipt has the wrong pool debt");
    }

    function reportedLoss(address a, uint256 lost, Kylix.Ledger memory from, Kylix.Ledger memory to, uint256 lenders) private view {
        uint256 i = indexOf(a);
        // What the new collateral is worth in units of the asset, after the loss.
        if (receipt.exists) require(receipt.raw[i] == owed(receipt.claims[i], to), "the receipt has the wrong amount of collateral");
        if (!receipt.losses) return;
        uint256 total = debt(from.debtShares, from) - debt(from.debtShares - lost, from);
        uint256 used = min(from.buffer, total);
        uint256 extra = to.buffer + used - from.buffer;
        require(receipt.individual[i] == debt(lost, from) && receipt.total[i] == total && receipt.buffer[i] == used, "the receipt has the wrong loan");
        require(receipt.lost[i] == lost && receipt.reserves[i] == from.reserves - to.reserves, "the receipt has the wrong loss");
        require(receipt.extra[i] == extra && receipt.lenders[i] == lenders, "the receipt has the wrong loss for lenders");
    }

    function indexOf(address a) private pure returns (uint256) { return a == USDC ? 0 : a == USDT ? 1 : 2; }

    /// The value in USD, with 18 decimals. Both price sources agree in this test.
    function usd(address a, uint256 raw) private view returns (uint256) { return floor(raw, push.price(a), one(a)); }

    /// A new borrower takes a loan, its collateral falls in price, and one of the four closing paths runs.
    function liquidation(address d, address c, uint256 path) private {
        Case memory k;
        if (d == c) return;
        (k.d, k.c, k.who) = (d, c, address(uint160(nextBorrower++)));
        visitor = k.who;
        if (path == 4) { exhaust(k); return; }
        // Paths 1 and 2 need collateral worth less than 1 USD after the fall.
        // On path 0, a loan below 1 USD may be liquidated as a whole.
        uint256 x = (path == 0 && draw(2) == 0) || path == 3 ? amount(c) * 100 : one(c) + draw(one(c) / (path == 0 ? 4 : 1));
        x -= x % step_(c);
        supply(c, k.who, x);
        if (look(d).l.cash < 4 * one(d)) supply(d, people[1], 10 * one(d) + amount(d));
        if (!borrow(d, k.who, look(d).l.cash / (path == 3 ? 10 : 2))) { goodbye(c, k.who); return; }
        address extra = secondAssets(k, path);
        wait_(1 + draw(3 days));
        for (uint256 i; i < 3; ++i) k.was[i] = look(assets[i]);
        k.closed = path != 0;
        if (path == 3) absorb(k);
        else {
            price(c, fallen(k, path));
            uint256 has = wallet(d, LIQUIDATOR);
            k.budget = up(2 * k.was[indexOf(d)].debt + 1, step_(d));
            uint256 value = pay(d, LIQUIDATOR, k.budget);
            if (path == 0) ordinary(k, value, extra != c && draw(2) == 0 ? extra : c);
            else allCollateral(k, value, path == 2);
            k.paid = has + k.budget - wallet(d, LIQUIDATOR);
            price(c, normal(c));
            if (k.collaterals) done(Did.SecondCollateral, d);
        }
        finish(k);
    }

    /// Compares every pool with the calculated state. Then the borrower repays what is left and leaves.
    function finish(Case memory k) private {
        bool rest;
        for (uint256 i; i < 3; ++i) if (own[assets[i]][k.who].debt > (assets[i] == k.d ? k.burned : 0)) rest = true;
        require(!receipt.exists || receipt.badDebt == (k.closed && rest), "the receipt is wrong about a loss");
        for (uint256 i; i < 3; ++i) settled(k, assets[i]);
        delete receipt;
        for (uint256 i; i < 3; ++i) if (draw(6) == 0) redeem(assets[i]); // other claims stay for later
        for (uint256 i; i < 3; ++i) repay(assets[i], k.who, 100 + draw(20), draw(2) == 0);
        for (uint256 i; i < 3; ++i) goodbye(assets[i], k.who);
    }

    /// An ordinary liquidation that takes exactly the last collateral. The rest of the loan becomes a loss in the same call.
    function exhaust(Case memory k) private {
        uint256 removed = 200_000 + draw(300_000); // 0.2 to 0.5 USD
        uint256 unit = one(k.c);
        uint256 low; // the price after the fall
        uint256 raw; // the collateral for the payment, before the 8%
        if (k.c == DOT) (low, raw) = (2e17, removed * 5e12);
        else {
            if (k.d == DOT) removed *= 2e12;
            raw = unit * 108 / 100 + draw(unit / 4);
            low = floor(usd(k.d, removed), unit, raw);
        }
        uint256 x = raw * 108 / 100;
        supply(k.c, k.who, x);
        if (look(k.d).l.cash < 4 * one(k.d)) supply(k.d, people[1], 10 * one(k.d) + amount(k.d));
        require(borrow(k.d, k.who, look(k.d).l.cash), "the last-collateral loan was refused");
        for (uint256 i; i < 3; ++i) k.was[i] = look(assets[i]);
        Kylix.Ledger memory l = k.was[indexOf(k.d)].l;
        uint256 mine = own[k.d][k.who].debt;
        require(debt(mine, l) > removed, "the test loan is too small");
        k.burned = mine - floor(debt(mine, l) - removed, Q, l.borrowIndex);
        require(debt(mine, l) - debt(mine - k.burned, l) == removed, "the test pays another amount");
        price(k.c, low);
        require(floor(floor(usd(k.d, removed), unit, low), 108, 100) == x, "the test does not take exactly the last collateral");
        k.claims[indexOf(k.c)] = own[k.c][k.who].deposit;
        k.closed = true;
        k.budget = up(2 * k.was[indexOf(k.d)].debt + 1, step_(k.d));
        uint256 has = wallet(k.d, LIQUIDATOR);
        uint256 value = pay(k.d, LIQUIDATOR, k.budget);
        liquidate(k, value, k.c);
        k.paid = has + k.budget - wallet(k.d, LIQUIDATOR);
        price(k.c, normal(k.c));
        done(Did.LiquidateAllCollateral, k.d);
        ++took[Did.LiquidateAllCollateral][k.c];
        finish(k);
    }

    /// Half of the borrowers also have a second collateral, and half ask for a second loan, which must be refused. Both are small.
    function secondAssets(Case memory k, uint256 path) private returns (address extra) {
        extra = k.c;
        address third = address(uint160(USDC) ^ uint160(USDT) ^ uint160(k.d) ^ uint160(k.c));
        uint256 loan = usd(k.d, debt(own[k.d][k.who].debt, look(k.d).l));
        if (draw(2) == 0) {
            address a = draw(4) != 0 ? k.d : third;
            uint256 x = least(a) * (1 + draw(8));
            if (usd(a, x) * 10 < loan) {
                supply(a, k.who, x);
                // Kylix does not use a new deposit as collateral for an existing loan until its owner asks for it.
                vm.prank(k.who);
                core.enableCollateral(a, "");
                extra = a;
                k.collaterals = true;
            }
        }
        if (draw(2) == 0) {
            uint256 x = least(third) * (1 + draw(8));
            if (look(third).l.cash < x * 2 + one(third)) supply(third, people[1], x * 4 + 10 * one(third));
            if (usd(third, x) * 10 < loan) require(!borrow(third, k.who, x), "a borrower has two loans");
        }
    }

    /// The price of `c` that gives a health of 0.97 for an ordinary liquidation. On the other paths, that collateral is worth 40% of the loans.
    function fallen(Case memory k, uint256 path) private view returns (uint256) {
        uint256 loans;
        uint256 others;
        for (uint256 i; i < 3; ++i) {
            address a = assets[i];
            loans += usd(a, debt(own[a][k.who].debt, k.was[i].l));
            if (a != k.c) others += usd(a, owed(own[a][k.who].deposit, k.was[i].l)) * config(a).liquidationThresholdPpb / 1e9;
        }
        uint256 full = usd(k.c, owed(own[k.c][k.who].deposit, k.was[indexOf(k.c)].l));
        if (path != 0) return floor(normal(k.c), loans * 4 / 10, full);
        return floor(normal(k.c), loans * 97 / 100 - others, full * config(k.c).liquidationThresholdPpb / 1e9);
    }

    function ordinary(Case memory k, uint256 value, address c) private {
        Kylix.Ledger memory l = k.was[indexOf(k.d)].l;
        uint256 mine = own[k.d][k.who].debt;
        k.burned = mine * (1 + draw(500_000)) / 1_000_000;
        uint256 deposit = own[c][k.who].deposit;
        if (c != k.c) {
            // The second collateral is small: repay only what half of it covers.
            uint256 most = floor(usd(c, owed(deposit, k.was[indexOf(c)].l)) / 2, one(k.d), push.price(k.d));
            k.burned = min(k.burned, floor(most, Q, l.borrowIndex));
        }
        bool whole = c == k.c && usd(k.d, debt(mine, l)) < 1e18;
        if (whole) k.burned = mine;
        // The liquidator receives the repaid value plus 8% in collateral, rounded down at every stage and never up.
        uint256 removed = debt(mine, l) - debt(mine - k.burned, l);
        uint256 raw = floor(floor(usd(k.d, removed), one(c), push.price(c)), 108, 100);
        k.claims[indexOf(c)] = floor(raw, Q, k.was[indexOf(c)].l.supplyIndex);
        require(k.claims[indexOf(c)] <= deposit && k.claims[indexOf(c)] != 0, "the test repays too much or too little");
        liquidate(k, value, c);
        uint256 got = owed(k.claims[indexOf(c)], k.was[indexOf(c)].l);
        uint256 exact = floor(removed * push.price(k.d), 108 * one(c), 100 * one(k.d) * push.price(c));
        near(exact, got, c == DOT ? step_(DOT) : 3);
        done(whole ? Did.LiquidateWholeLoan : Did.Liquidate, k.d);
        ++took[whole ? Did.LiquidateWholeLoan : Did.Liquidate][c];
        if (c == k.d) done(Did.SameAssetClaim, k.d);
    }

    /// The liquidator takes all remaining collateral. The repaid value plus 8% must cover it.
    function allCollateral(Case memory k, uint256 value, bool twoParts) private {
        uint256 worth;
        for (uint256 i; i < 3; ++i) {
            k.claims[i] = own[assets[i]][k.who].deposit;
            worth += usd(assets[i], owed(k.claims[i], k.was[i].l)) + 1;
        }
        Kylix.Ledger memory l = k.was[indexOf(k.d)].l;
        uint256 mine = own[k.d][k.who].debt;
        uint256 enough = ceil(ceil(worth, one(k.d) * 100, push.price(k.d) * 108) + 2, Q, l.borrowIndex);
        uint256 first = twoParts ? mine / 10 : 0;
        if (twoParts) enough += first / 1000 + Q / l.borrowIndex * 4;
        require(enough > first, "the test splits the payment badly");
        // Paying 1% less must be refused: it would give more than 8%.
        close(k, value, first, enough * 99 / 100 - first, false);
        close(k, value, first, enough - first, true);
        k.burned = enough;
        uint256 removed = debt(mine, l) - debt(mine - enough, l);
        require((worth - 3) * 100 <= usd(k.d, removed) * 108 + 100, "the liquidator receives more than 8% extra");
        done(twoParts ? Did.LiquidateTerminal : Did.LiquidateDust, k.d);
        ++took[twoParts ? Did.LiquidateTerminal : Did.LiquidateDust][k.c];
        for (uint256 i; i < 3; ++i) if (assets[i] == k.d && k.claims[i] != 0) done(Did.SameAssetClaim, k.d);
    }

    function close(Case memory k, uint256 value, uint256 first, uint256 second, bool works) private {
        bytes memory data = first == 0
            ? abi.encodeCall(Kylix.liquidateDust, (k.who, k.d, second, k.budget, 0, "", block.timestamp))
            : abi.encodeCall(Kylix.liquidateTerminal, (Kylix.Terminal(k.who, k.d, k.c, first, second, k.budget, 0, 0, block.timestamp), ""));
        vm.prank(LIQUIDATOR);
        (bool ok, bytes memory why) = address(core).call{ value: value }(data);
        if (works && !ok) assembly { revert(add(why, 32), mload(why)) }
        if (works && first == 0) keep(abi.decode(why, (Kylix.DustResult)));
        else if (works) keep(abi.decode(why, (Kylix.TerminalResult)));
        require(works || (!ok && bytes4(why) == bytes4(keccak256("MinOutput(uint256,uint256)"))), "too small a payment is accepted");
    }

    /// Governance could once mark a deposit as worthless, and so forgive a loan. The live code must refuse that.
    /// The code that writes off such a loan is still there. To check its arithmetic, the test puts the old setting
    /// directly into the storage of its own copy. Nobody can do that on Hub.
    function markWorthless(address a, uint256 raw) private {
        (bool ok, bytes memory why) = address(core).call(abi.encodeCall(core.setUnpricedDustRaw, (a, raw)));
        require(!ok && keccak256(why) == keccak256(abi.encodeWithSignature("InvalidConfig()")), "governance can mark a deposit as worthless");
        vm.record();
        require(core.unpricedDustRaw(a) == 0, "a deposit is already worthless");
        (bytes32[] memory reads,) = vm.accesses(address(core));
        vm.store(address(core), reads[reads.length - 1], bytes32(raw));
        require(core.unpricedDustRaw(a) == raw, "the test changed another setting");
    }

    function absorb(Case memory k) private {
        for (uint256 i; i < 3; ++i) {
            address a = assets[i];
            uint256 x = own[a][k.who].deposit;
            if (x != 0) markWorthless(a, (owed(x, k.was[i].l) / step_(a) + 1) * step_(a));
        }
        core.absorbBadDebt(k.who);
        for (uint256 i; i < 3; ++i) core.setUnpricedDustRaw(assets[i], 0);
        done(Did.AbsorbDebt, k.d);
    }

    /// Calculates the complete new state of one pool from the old one, and compares.
    function settled(Case memory k, address a) private {
        Own storage borrower = own[a][k.who];
        uint256 mine = borrower.debt;
        uint256 burned = a == k.d ? k.burned : 0;
        uint256 lost = k.closed ? mine - burned : 0;
        Pool memory want = k.was[indexOf(a)];
        reported(k, a, want, mine, burned);
        uint256 paid = afterPayment(a, want, mine, burned);
        if (a == k.d) {
            require(k.paid == paid, "the liquidator pays the wrong amount");
            purse[a][LIQUIDATOR] -= paid;
        }
        Kylix.Ledger memory before = abi.decode(abi.encode(want.l), (Kylix.Ledger)); // a copy
        if (lost != 0) afterLoss(a, want, lost);
        reportedLoss(a, lost, before, want.l, owed(before.supplyShares, before) - owed(want.l.supplyShares, want.l));
        borrower.debt = mine - burned - lost;
        borrower.deposit -= k.claims[indexOf(a)];
        own[a][LIQUIDATOR].claim += k.claims[indexOf(a)];
        check(a, k.who);
        check(a, LIQUIDATOR);
        settledNow(a, want.l, burned + lost != 0);
    }

    /// A changed loan must save the interest. In other pools of the borrower, Kylix may save it or leave it for later.
    function settledNow(address a, Kylix.Ledger memory want, bool changed) private {
        if (changed || stored(a).l.accruedAt == block.timestamp) saves(a);
        same(want, look(a).l);
    }

    /// Changes `p` to what it must be after the payment.
    function afterPayment(address a, Pool memory p, uint256 mine, uint256 burned) private pure returns (uint256 paid) {
        if (burned == 0) return 0;
        paid = up(debt(burned, p.l), step_(a));
        near(paid, debt(mine, p.l) - debt(mine - burned, p.l), step_(a));
        p.l.debtShares -= burned;
        uint256 left = debt(p.l.debtShares, p.l);
        near(paid, p.debt - left, step_(a));
        p.l.buffer += paid - (p.debt - left);
        p.l.cash += paid;
        p.debt = left;
    }

    /// Changes `p` to what it must be after a loss. The buffer pays first, then the reserves, then lenders.
    function afterLoss(address a, Pool memory p, uint256 lost) private {
        p.l.debtShares -= lost;
        uint256 loss = p.debt - debt(p.l.debtShares, p.l);
        uint256 part = min(p.l.buffer, loss);
        p.l.buffer -= part;
        loss -= part;
        part = min(p.l.reserves, loss);
        p.l.reserves -= part;
        loss -= part;
        if (loss == 0) return;
        uint256 left = p.owed - loss;
        p.l.supplyIndex = floor(left, Q, p.l.supplyShares);
        if (p.l.supplyIndex == 0) p.l.exhausted = true; // lenders have nothing left
        // Lowering every balance can take slightly more than the loss. That part stays in the buffer.
        uint256 extra = left - owed(p.l.supplyShares, p.l);
        require(extra <= 1 + p.l.supplyShares / Q, "supplier loss rounding");
        p.l.buffer += extra;
        done(Did.SupplierLoss, a);
        if (own[a][LIQUIDATOR].claim != 0) done(Did.OldClaimInLoss, a);
    }

    function same(Kylix.Ledger memory want, Kylix.Ledger memory got) private pure {
        require(got.debtShares == want.debtShares, "a loan was not closed as expected");
        require(got.borrowIndex == want.borrowIndex, "other borrowers' loans changed");
        require(got.cash == want.cash && got.supplyShares == want.supplyShares, "settlement cash");
        require(got.reserves == want.reserves, "reserves used");
        require(got.exhausted == want.exhausted && got.terminal == want.terminal, "the pool has the wrong status");
        require(got.supplyIndex == want.supplyIndex, "lenders lose the wrong amount");
        require(got.buffer == want.buffer, "a settlement remainder is not in the buffer");
    }

    /// The liquidator takes the collateral out, except for a part worth less than one unit, and closes that part.
    function redeem(address a) private {
        uint256 mine = own[a][LIQUIDATOR].claim;
        if (mine == 0) return;
        Pool memory was = look(a);
        if (owed(mine, was.l) >= step_(a)) refuse(a, LIQUIDATOR, 1);
        // Take everything out at once, or leave exactly one transferable unit, or leave about half a unit and close it.
        uint256 kind = draw(3);
        uint256 rest = kind == 0 ? 0 : kind == 1 ? ceil(step_(a), Q, was.l.supplyIndex) : floor(step_(a), Q, was.l.supplyIndex) / 2;
        if (owed(mine, was.l) >= step_(a) && (mine <= rest || owed(mine - rest, was.l) < step_(a))) rest = 0;
        uint256 x = mine <= rest ? 0 : owed(mine - rest, was.l);
        x -= x % step_(a);
        if (x > was.l.cash) { supply(a, people[2], x + least(a)); was = look(a); }
        if (x != 0) {
            uint256 had = wallet(a, LIQUIDATOR);
            vm.prank(LIQUIDATOR);
            (uint256 paid,) = core.withdrawLiquidationClaim(a, mine - rest, 1, LIQUIDATOR, block.timestamp);
            require(paid == x && wallet(a, LIQUIDATOR) == had + x, "claim rounds down to a transferable amount");
            _paidOut(a, was, mine, mine - rest, x, step_(a));
            own[a][LIQUIDATOR].claim = rest;
            purse[a][LIQUIDATOR] += x;
            check(a, LIQUIDATOR);
            mine = rest;
            was = look(a);
            done(rest == 0 ? Did.RedeemWholeClaim : Did.RedeemClaim, a);
            if (rest == 0) return;
            if (kind == 1) { lastUnit(a, mine); return; }
        }
        require(owed(mine, was.l) < step_(a), "the claim is not a leftover");
        closeLeftover(a, LIQUIDATOR, 1, mine);
        own[a][LIQUIDATOR].claim = 0;
        check(a, LIQUIDATOR);
        _paidOut(a, was, mine, mine, 0, step_(a));
        done(Did.CloseClaim, a);
    }

    /// A claim worth exactly one transferable unit cannot be closed, but it can be taken out.
    function lastUnit(address a, uint256 mine) private {
        if (stored(a).l.cash < step_(a)) supply(a, people[2], least(a));
        Pool memory was = look(a);
        require(owed(mine, was.l) == step_(a) && owed(mine - 1, was.l) < step_(a), "the claim is not exactly one unit");
        refuse(a, LIQUIDATOR, 1);
        uint256 had = wallet(a, LIQUIDATOR);
        vm.prank(LIQUIDATOR);
        (uint256 paid,) = core.withdrawLiquidationClaim(a, mine, 1, LIQUIDATOR, block.timestamp);
        require(paid == step_(a) && wallet(a, LIQUIDATOR) == had + paid, "the last unit was not paid");
        own[a][LIQUIDATOR].claim = 0;
        purse[a][LIQUIDATOR] += paid;
        check(a, LIQUIDATOR);
        _paidOut(a, was, mine, mine, paid, step_(a));
    }

    // ---------------------------------------------------------------- everybody together

    function totals() private {
        for (uint256 i; i < 3; ++i) {
            address a = assets[i];
            Pool memory p = look(a);
            unchanged(a, config(a));
            uint256 deposits; uint256 debts;
            check(a, TREASURY);
            for (uint256 j; j < 6; ++j) {
                address who = j < 4 ? people[j] : j == 4 ? LIQUIDATOR : visitor;
                check(a, who);
                deposits += own[a][who].deposit + own[a][who].claim;
                debts += own[a][who].debt;
            }
            // Earlier temporary accounts are empty, so these are all owners.
            require(deposits == p.l.supplyShares && debts == p.l.debtShares, "somebody's shares are missing");
        }
    }

    function takeOut(address a, address who) private {
        if (withdraw(a, who, 0, true)) return;
        Pool memory was = look(a);
        uint256 mine = own[a][who].deposit;
        if (mine == 0) return;
        require(owed(mine, was.l) < step_(a), "the deposit is not a leftover");
        closeLeftover(a, who, 0, mine);
        own[a][who].deposit = 0;
        check(a, who);
        _paidOut(a, was, mine, mine, 0, step_(a));
    }

    /// A temporary account takes everything out. Another person deposits first if the pool has too little cash.
    function goodbye(address a, address who) private {
        uint256 x = owed(own[a][who].deposit, look(a).l);
        x -= x % step_(a);
        if (x > look(a).l.cash) supply(a, people[2], x + least(a));
        takeOut(a, who);
        check(a, who);
        require(own[a][who].deposit == 0 && own[a][who].debt == 0 && own[a][who].claim == 0, "a temporary account is not empty");
    }

    /// Everybody repays and leaves. What stays must be exactly the reserves and the buffer.
    function everybodyLeaves() private {
        for (uint256 i; i < 3; ++i) for (uint256 j; j < 4; ++j) repay(assets[i], people[j], 0, true);
        for (uint256 i; i < 3; ++i) {
            redeem(assets[i]);
            for (uint256 j; j < 4; ++j) takeOut(assets[i], people[j]);
            for (uint256 j; j < 4; ++j) check(assets[i], people[j]);
            collect(assets[i], type(uint128).max);
            Pool memory p = stored(assets[i]);
            require(p.l.debtShares == 0 && p.l.supplyShares == 0 && p.l.cash == p.l.reserves + p.l.buffer, "money is missing at the end");
            require(p.l.reserves < step_(assets[i]), "collectable reserves stayed behind");
        }
        totals(); // all pools again, after the last person has left
        for (uint160 who = 0x1000000; who < nextBorrower; ++who) for (uint256 i; i < 3; ++i) check(assets[i], address(who)); // all empty
    }

    /// Random histories of 40 steps, each followed by everybody leaving.
    function testFuzz_everyRemainderIsSmallAndAccountedFor(uint256 seed) public {
        random = seed;
        for (uint256 i; i < 40; ++i) this.step();
        everybodyLeaves();
    }

    function test_lendersLoseEverythingUsdc() public { totalLoss(USDC); }
    function test_lendersLoseEverythingUsdt() public { totalLoss(USDT); }
    function test_lendersLoseEverythingDot() public { totalLoss(DOT); }

    /// One borrower takes almost all the money of a pool, a lender withdraws the rest, and the borrower never pays. The buffer and the reserves pay the interest, and lenders lose the rest.
    function totalLoss(address d) private {
        Case memory k;
        (k.d, k.c, k.who, k.closed) = (d, d == DOT ? USDC : DOT, address(uint160(nextBorrower++)), true);
        visitor = k.who;
        supply(d, people[0], 7 * one(d));
        supply(d, people[1], 6 * one(d));
        supply(k.c, k.who, 1000 * one(k.c));
        require(borrow(d, k.who, 12 * one(d)) && withdraw(d, people[1], one(d), false) && stored(d).l.cash == 0, "the pool still has cash");
        wait_(20 days);
        for (uint256 i; i < 3; ++i) k.was[i] = look(assets[i]);
        absorb(k);
        for (uint256 i; i < 3; ++i) settled(k, assets[i]);
        Pool memory p = stored(d);
        require(p.l.supplyIndex == 0 && p.l.exhausted && p.owed == 0 && p.held == 0 && p.l.reserves == 0 && p.l.buffer == 0, "the pool is not empty");
        goodbye(k.c, k.who);
        everybodyLeaves();
    }

    /// A fixed long history. Every operation must have happened, or the test proves nothing.
    function test_everyOperationHappens() public {
        random = 9;
        for (uint256 i; i < 5000; ++i) this.step();
        everybodyLeaves();
        string[30] memory names = [
            "deposit", "borrow", "repay part", "repay all", "withdraw part", "withdraw all", "close a leftover deposit", "interest",
            "collect reserves", "add capital", "liquidate", "liquidate the last collateral", "liquidate and write off", "write off a loan",
            "take out liquidated collateral", "close a leftover claim", "loss for lenders",
            "liquidate with two collaterals", "refuse a loan in a second asset", "take collateral in the asset of the loan", "loss while an old claim waits",
            "take out a whole claim at once", "ordinary repayment that covers everything", "liquidate a whole small loan",
            "liquidate exactly the last collateral", "refuse to close a deposit of one unit", "refuse to close liquidated collateral of one unit", "withdraw all of one collateral with a loan", "save interest and change the reserve share", "save interest and change the rate curve"
        ];
        for (uint256 i; i < names.length; ++i) {
            uint256[3] memory times;
            for (uint256 j; j < 3; ++j) times[j] = did[Did(i)][assets[j]];
            emit log_named_string(names[i], string.concat("USDC ", vm.toString(times[0]), ", USDt ", vm.toString(times[1]), ", DOT ", vm.toString(times[2])));
            require(times[0] >= 20 && times[1] >= 20 && times[2] >= 20, string.concat("this almost never happened: ", names[i]));
        }
        Did[5] memory kinds = [Did.Liquidate, Did.LiquidateDust, Did.LiquidateTerminal, Did.LiquidateWholeLoan, Did.LiquidateAllCollateral];
        for (uint256 i; i < 5; ++i) for (uint256 j; j < 3; ++j) {
            require(took[kinds[i]][assets[j]] >= 20, string.concat("this collateral was almost never used: ", names[uint256(kinds[i])]));
        }
    }
}
