// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {TreasuryBase} from "./TreasuryBase.sol";
import {MockToken, ForceSend} from "../mocks/Mocks.sol";
import {VeythTreasury as Treasury} from "../../src/VeythTreasury.sol";
import {VeythAuth as Auth} from "../../src/VeythAuth.sol";

/// Random agent spends (any amount, any recipient, any allowance), time jumps, forced ETH, owner deposits,
/// guardian freezes and one genuine dual-signed unfreeze. Ghost accounting must match the contract exactly.
contract TreasuryHandler is Test {
    Treasury internal immutable t;
    MockToken internal immutable token;
    address internal immutable owner;
    address internal immutable agent;
    address internal immutable guardian;
    address internal constant R1 = address(0xBEEF);
    address internal constant R2 = address(0xCAFE);
    address internal constant ATTACKER = 0xA77AC00000000000000000000000000000000003;
    Auth.Unfreeze internal uf;
    bytes internal ufEcdsa;
    bytes internal ufPq;

    uint256 public paidEth;
    uint256 public paidTok;
    uint256 public deposited;
    uint256 public forced;
    uint256 public spends;
    bool public broken;

    constructor(Treasury t_, MockToken tok, address o, address a, address g, Auth.Unfreeze memory u, bytes memory e, bytes memory p) {
        (t, token, owner, agent, guardian) = (t_, tok, o, a, g);
        uf = u;
        ufEcdsa = e;
        ufPq = p;
    }

    function spend(uint256 id, uint256 amt, uint256 who) external {
        id = who % 10 == 9 ? 2 : id % 2; // ~10% nonexistent allowance
        address r = who % 5 == 0 ? ATTACKER : (who % 5 < 3 ? R1 : R2); // ~20% attacker, R2 invalid for id 1
        amt = bound(amt, 0, id == 1 ? 120 ether : 1.2 ether); // up to 20% over maxPerTx
        bool frozenBefore = t.frozen();
        uint256 expiry = id < 2 ? t.getAllowance(id).expiry : 0;
        vm.prank(agent);
        try t.agentSpend(id, r, amt) {
            spends++;
            if (frozenBefore || block.timestamp > expiry || r == ATTACKER || (id == 1 && r == R2)) broken = true;
            if (id == 0) paidEth += amt;
            else paidTok += amt;
        } catch {}
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 0, 12 hours)); // crosses period and, eventually, expiry
    }

    function deposit(uint256 amt) external {
        amt = bound(amt, 1, 1 ether);
        if (address(t).balance + amt > t.ethCap()) return;
        vm.deal(owner, amt);
        vm.prank(owner);
        t.depositETH{value: amt}();
        deposited += amt;
    }

    function force(uint256 amt) external {
        amt = bound(amt, 1, 0.5 ether);
        vm.deal(address(this), amt);
        new ForceSend{value: amt}(payable(address(t)));
        forced += amt;
    }

    function freeze(uint256 seed) external {
        if (seed % 16 != 0) return; // rare, so most runs exercise spending
        vm.prank(guardian);
        t.freeze();
    }

    function unfreezeOnce() external {
        if (!t.frozen() || t.freezeEpoch() != 1 || t.nonce() != 4) return;
        t.unfreeze(uf, ufEcdsa, ufPq);
    }
}

contract TreasuryInvariantTest is TreasuryBase {
    TreasuryHandler internal h;
    uint256 internal eth0;
    uint256 internal tok0;

    function setUp() public override {
        super.setUp();
        _bootstrap();
        _fund(5 ether, 1_000 ether);
        eth0 = address(t0).balance;
        tok0 = token.balanceOf(address(t0));
        Auth.Unfreeze memory u = _uf(".unfreeze1");
        h = new TreasuryHandler(t0, token, alice, agent, guardian, u, _ecdsa(ALICE_KEY, t0, Auth.hash(u)), _pq(".unfreeze1"));
        targetContract(address(h));
    }

    function invariant_caps_and_ghost_accounting() public view {
        Treasury.Allowance memory a = t0.getAllowance(0);
        Treasury.Allowance memory b = t0.getAllowance(1);
        assertLe(a.spentTotal, a.totalCap);
        assertLe(b.spentTotal, b.totalCap);
        assertLe(a.spentInPeriod, a.periodCap);
        assertLe(b.spentInPeriod, b.periodCap);
        assertEq(a.spentTotal, h.paidEth());
        assertEq(b.spentTotal, h.paidTok());
        assertEq(address(t0).balance, eth0 + h.deposited() + h.forced() - h.paidEth());
        assertEq(token.balanceOf(address(t0)), tok0 - h.paidTok());
    }

    function invariant_no_unauthorized_outflow() public view {
        assertFalse(h.broken());
        assertEq(address(0xA77AC00000000000000000000000000000000003).balance, 0);
        assertEq(token.balanceOf(address(0xA77AC00000000000000000000000000000000003)), 0);
        assertEq(token.balanceOf(address(0xCAFE)), 0); // R2 is not approved for the token allowance
        assertEq(t0.allowanceCount(), 2);
        assertLe(t0.nonce(), 5); // only the single genuine unfreeze can consume an owner nonce
    }
}
