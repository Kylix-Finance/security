// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.38;

// Only the public functions of Kylix that the test calls. The code behind them comes from Polkadot Hub.
interface Kylix {
    struct Roles { address timelock; address guardian; address council; address treasury; }
    struct Bounds { uint32 maxPools; uint32 maxPositions; uint32 maxAssetsPerCall; uint32 maxPageSize; uint32 maxOracleDataBytes; uint64 maxRecoveryGraceDuration; }
    struct Identity { uint32 poolId; uint8 decimals; uint256 granularity; }
    struct Curve { uint256 y0; uint256 ym; uint256 y1; uint256 xm; }
    struct Config {
        Curve rateModel;
        uint32 collateralFactorPpb; uint32 liquidationThresholdPpb; uint32 reserveFactorPpb; uint32 closeFactorPpm; uint32 bonusPpm;
        uint256 fullCloseHealthWad; uint256 fullCloseDebtUsdWad; uint256 dustCollateralUsdWad;
        uint256 haircutBudgetRaw; uint256 maximumSupplyCapRaw; uint256 maximumBorrowCapRaw;
    }
    struct Limits { uint256 supplyCapRaw; uint256 borrowCapRaw; uint256 minSupplyRaw; uint256 minBorrowRaw; uint256 minWithdrawRaw; }
    struct Ledger {
        uint256 cash; uint256 reserves; uint256 buffer; uint256 debtShares; uint256 supplyShares;
        uint256 borrowIndex; uint256 supplyIndex; uint64 accruedAt; bool exhausted; bool terminal;
    }
    struct Headroom { uint256[8] values; }
    struct Projection {
        uint64 observedAt; uint64 configVersion; Ledger stored; Ledger projected;
        uint256 interest; uint256 reserveDelta; uint256 liabilityDelta; uint256 bufferDelta;
        uint256 beforeUtilization; uint256 endpointUtilization; uint256 sampledRate; uint256 endpointRate;
        Headroom beforeHeadroom; Headroom endpointHeadroom; bool terminalTransition; bool borrowBoundary; bool supplyBoundary;
    }
    struct Position { uint256 depositShares; uint256 debtShares; uint256 claimShares; bool collateralDisabled; }
    struct Risk {
        uint256 collateralLow; uint256 collateralHigh; uint256 borrowLimit; uint256 threshold;
        uint256 debtLow; uint256 debtHigh; uint256 headroom; bool withinBorrowLimit; bool liquidatable;
    }
    struct Liquidation { uint64 id; uint256 paid; uint256 burned; uint256 debtRemoved; uint256 claimShares; uint256 claimRaw; bool badDebt; }
    struct Claim { address asset; uint256 shares; uint256 raw; }
    struct Lost { address asset; uint256 shares; uint256 individual; uint256 total; uint256 buffer; uint256 reserves; uint256 lenders; uint256 extra; }
    struct DustResult { uint64 id; uint256 paid; uint256 burned; uint256 debtRemoved; uint256 poolDebtRemoved; uint256 value; bool badDebt; Claim[] claims; }
    struct TerminalResult {
        uint64 id; uint256 firstBurned; uint256 secondBurned; uint256 firstRemoved; uint256 secondRemoved; uint256 paid; uint256 poolDebtRemoved;
        uint256 value; bool badDebt; Claim[] claims; Lost[] losses;
    }
    struct Terminal {
        address borrower; address debtAsset; address collateralAsset; uint256 ordinaryBurn; uint256 terminalBurn;
        uint256 maxPayment; uint256 minimumRaw; uint256 minimumUsd; uint256 deadline;
    }

    function initializeWithGuardians(Roles calldata, Bounds calldata, address router, uint64 grace, address second) external;
    function registerPool(address, Identity calldata, Config calldata) external;
    function setPoolLimits(address, Limits calldata) external;
    function setBorrowUtilizationLimitPpb(address, uint32) external;
    function borrowUtilizationLimitPpb(address) external view returns (uint32);
    function bindMinimumBalanceAdapter(address) external;
    function configureProtectedSeed(address, uint256, bytes32) external;
    function setUnpricedDustRaw(address, uint256) external;
    function activatePool(address) external;
    function setReserveFactor(address, uint32) external;
    function setRateModel(address, Curve calldata) external;
    function protectedSeedStatus(address) external view returns (uint256 required);
    function unpricedDustRaw(address) external view returns (uint256);
    function getPool(address) external view returns (Identity memory, Config memory, Limits memory, Ledger memory, bool);
    function projectPool(address) external view returns (Projection memory);
    function getPosition(address, address) external view returns (Position memory);
    function accountRisk(address, bytes calldata) external view returns (Risk memory);
    function supply(address, uint256, uint256, uint256) external payable returns (uint256);
    function borrow(address, uint256, uint256, bytes calldata, uint256) external returns (uint256);
    function repay(address, uint256, uint256) external payable returns (uint256, uint256);
    function repayAll(address, uint256, uint256) external payable returns (uint256, uint256);
    function withdraw(address, uint256, uint256, bytes calldata) external returns (uint256);
    function withdrawAll(address, uint256, uint256, bytes calldata) external returns (uint256, uint256);
    function enableCollateral(address, bytes calldata) external;
    function closeDustPosition(address, uint8) external returns (uint256);
    function collectReserves(address, uint256) external returns (uint256);
    function recapitalize(address, uint256) external payable;
    function liquidate(address, address, address, uint256, uint256, uint256, bytes calldata, uint256) external payable returns (Liquidation memory);
    function liquidateDust(address, address, uint256, uint256, uint256, bytes calldata, uint256) external payable;
    function liquidateTerminal(Terminal calldata, bytes calldata) external payable;
    function withdrawLiquidationClaim(address, uint256, uint256, address, uint256) external returns (uint256, uint256);
    function absorbBadDebt(address) external;
}

interface Router {
    function setAssetConfig(address, address, address, uint32, uint32, uint32) external;
}

interface Vm {
    function record() external;
    function accesses(address) external returns (bytes32[] memory reads, bytes32[] memory writes);
    function etch(address, bytes calldata) external;
    function store(address, bytes32, bytes32) external;
    function load(address, bytes32) external view returns (bytes32);
    function deal(address, uint256) external;
    function prank(address) external;
    function warp(uint256) external;
    function getBlockTimestamp() external view returns (uint256);
    function readFile(string calldata) external view returns (string memory);
    function toString(uint256) external pure returns (string memory);
    function parseBytes(string calldata) external pure returns (bytes memory);
}

// The proxy stores its first settings while it is created. Its code is then replaced by the live proxy code.
contract StartProxy {
    constructor(address implementation, bytes memory data) {
        bytes32 slot = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
        assembly { sstore(slot, implementation) }
        (bool ok, bytes memory why) = implementation.delegatecall(data);
        if (!ok) assembly { revert(add(why, 32), mload(why)) }
    }
}

// A token with exact transfers. It stands in for the USDC and USDt that Polkadot Hub itself provides.
contract Token {
    mapping(address => uint256) public balanceOf;
    function decimals() external pure returns (uint8) { return 6; }
    function allowance(address, address) external pure returns (uint256) { return type(uint256).max; }
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function transfer(address to, uint256 amount) external returns (bool) { return move(msg.sender, to, amount); }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) { return move(from, to, amount); }
    function move(address from, address to, uint256 amount) private returns (bool) {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

// Hub keeps at least 0.01 USDC and USDt in an account. This stands in for the contract that records that minimum.
contract Minimums {
    struct Record { uint128 minimum; uint32 blockNumber; uint32 specVersion; uint64 observedAt; bytes32 blockHash; bytes32 evidence; }
    address public timelock = msg.sender;
    uint64 public constant maxEvidenceAge = 7 days;
    function sourceId(uint32) external pure returns (bytes32) { return "test"; }
    function minimumOf(address asset) external view returns (uint8, uint32, Record memory) {
        return (2, uint32(uint160(asset) >> 128), Record(10_000, 1, 1, uint64(block.timestamp), "block", "evidence"));
    }
}

contract Prices {
    mapping(address => uint256) public price;
    function set(address asset, uint256 value) external { price[asset] = value; }
    function readPrice(address asset, bytes calldata) external view returns (uint256, uint256) { return (price[asset], block.timestamp); }
}
