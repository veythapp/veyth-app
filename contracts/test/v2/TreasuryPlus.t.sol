// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {TreasuryBase} from "./TreasuryBase.sol";
import {MockToken, ForceSend} from "../mocks/Mocks.sol";
import {VeythTreasury as Treasury} from "../../src/VeythTreasury.sol";
import {VeythTreasuryFactory as TFactory} from "../../src/VeythTreasuryFactory.sol";
import {VeythAuth as Auth} from "../../src/VeythAuth.sol";
import {QyronWithdrawalAuth as AuthV1} from "../legacy/QyronWithdrawalAuth.sol";
import {IMLDSAVerifier} from "../../src/vendor/fireblocks-mldsa/IMLDSAVerifier.sol";

/// Recipient that re-enters agentSpend when paid. Its state lives in immutables, so vm.etch can copy it to R1.
contract ReenteringRecipient {
    Treasury internal immutable t;

    constructor(Treasury t_) {
        t = t_;
    }

    receive() external payable {
        t.agentSpend(0, address(this), 1); // must hit the reentrancy lock -> outer transfer fails
    }
}

contract RevertingRecipient {
    receive() external payable {
        revert("no");
    }
}

/// Minimal EIP-7702 delegate: accepts ETH, forwards arbitrary calls when invoked by the account itself.
contract Delegate7702 {
    receive() external payable {}

    function exec(address to, bytes calldata data) external payable {
        require(msg.sender == address(this), "self only");
        (bool ok, bytes memory ret) = to.call{value: msg.value}(data);
        if (!ok) assembly { revert(add(ret, 32), mload(ret)) }
    }
}

contract TreasuryPlusTest is TreasuryBase {
    uint256 internal constant HIGH_S_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;

    event AgentSpent(
        uint256 indexed allowanceId,
        address indexed agent,
        address indexed recipient,
        address asset,
        uint256 amount,
        uint256 spentInPeriod,
        uint256 spentTotal
    );
    event Frozen(address indexed by, uint256 indexed freezeEpoch);

    // =============================================================== factory

    function test_factory_refuses_every_chain_but_local_and_robinhood() public {
        uint256[4] memory ids = [uint256(1), 8453, 42161, 11155111];
        for (uint256 i; i < ids.length; ++i) {
            vm.chainId(ids[i]);
            vm.expectRevert(TFactory.UnsupportedChain.selector);
            new TFactory(IMLDSAVerifier(address(verifier)), registry, ETH_CAP, MAX_TOKEN_CAP);
        }
    }

    /// On 4663 only the pinned Phase 7 verifier and registry are accepted (the positive path runs on a read-only
    /// mainnet fork: TreasuryMainnetFork.t.sol). Local dependencies are refused.
    function test_factory_on_robinhood_requires_pinned_dependencies() public {
        vm.chainId(4663);
        vm.expectRevert(TFactory.InvalidDependency.selector);
        new TFactory(IMLDSAVerifier(address(verifier)), registry, 0.001 ether, 0);
        assertEq(tf.MAINNET_MAX_ETH_CAP(), 0.001 ether);
    }

    function test_factory_rejects_bad_dependencies() public {
        vm.expectRevert(TFactory.InvalidDependency.selector);
        new TFactory(IMLDSAVerifier(address(verifier)), registry, 0, MAX_TOKEN_CAP);
        vm.expectRevert(TFactory.InvalidDependency.selector);
        new TFactory(IMLDSAVerifier(address(0x1234)), registry, ETH_CAP, MAX_TOKEN_CAP);
    }

    function test_factory_pop_bound_to_owner_and_index() public {
        bytes memory pop0 = vm.parseJsonBytes(fx, ".popT0");
        vm.prank(alice); // alice's next index is 2: index-0 PoP replay fails
        vm.expectRevert(TFactory.InvalidProofOfPossession.selector);
        tf.createTreasury(pkA, pop0);
        vm.prank(ATTACKER); // another owner cannot reuse alice's PoP
        vm.expectRevert(TFactory.InvalidProofOfPossession.selector);
        tf.createTreasury(pkA, pop0);
        assertTrue(tf.isTreasury(address(t0)) && tf.isTreasury(address(t1)));
        assertEq(t0.owner(), alice);
        assertEq(t0.pkBlobCodeHash(), t0.pkBlob().codehash);
    }

    // =============================================================== owner withdrawal (dual signature)

    function test_withdraw_dual_signed_via_relayer() public {
        _fund(2 ether, 0);
        Auth.Withdraw memory w = _wd(".wdEth0");
        bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(w));
        vm.prank(ATTACKER); // anyone may relay; authority comes only from the two signatures
        t0.withdraw(w, e, _pq(".wdEth0"));
        assertEq(R1.balance, 1 ether);
        assertEq(t0.nonce(), 1);
        vm.expectRevert(Treasury.BadNonce.selector); // replay
        t0.withdraw(w, e, _pq(".wdEth0"));
    }

    function _withdrawFails(Auth.Withdraw memory w, bytes memory e, bytes memory pq, bytes4 err) internal {
        uint256 bal = address(t0).balance;
        uint256 n = t0.nonce();
        vm.expectRevert(err);
        t0.withdraw(w, e, pq);
        assertEq(address(t0).balance, bal);
        assertEq(t0.nonce(), n);
    }

    /// Each field mutated, with a VALID owner ECDSA over the mutated intent: the ML-DSA half alone must reject.
    function test_withdraw_every_field_tamper_rejected_by_pq_half() public {
        _fund(5 ether, 0);
        bytes memory pq = _pq(".wdEth0");
        Auth.Withdraw memory w;
        for (uint256 i; i < 4; ++i) {
            w = _wd(".wdEth0");
            if (i == 0) w.recipient = ATTACKER;
            if (i == 1) w.amount = 2 ether;
            if (i == 2) w.deadline = DEADLINE - 1;
            if (i == 3) w.asset = TOKEN; // unsupported on a fresh treasury -> rejected even earlier
            _withdrawFails(
                w,
                _ecdsa(ALICE_KEY, t0, Auth.hash(w)),
                pq,
                i == 3 ? Treasury.UnsupportedAsset.selector : Treasury.InvalidPostQuantumSignature.selector
            );
        }
    }

    function test_withdraw_classical_half_required() public {
        _fund(2 ether, 0);
        Auth.Withdraw memory w = _wd(".wdEth0");
        bytes memory pq = _pq(".wdEth0");
        _withdrawFails(w, _ecdsa(AGENT_KEY, t0, Auth.hash(w)), pq, Treasury.InvalidClassicalSignature.selector);
        _withdrawFails(w, _ecdsa(GUARDIAN_KEY, t0, Auth.hash(w)), pq, Treasury.InvalidClassicalSignature.selector);
        _withdrawFails(w, "", pq, Treasury.InvalidClassicalSignature.selector);
        // High-s twin of a valid signature (EIP-2 malleability) is rejected.
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ALICE_KEY, t0.authDigest(Auth.hash(w)));
        bytes memory hi = abi.encodePacked(r, bytes32(HIGH_S_N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        _withdrawFails(w, hi, pq, Treasury.InvalidClassicalSignature.selector);
    }

    function test_withdraw_pq_half_required() public {
        _fund(2 ether, 0);
        Auth.Withdraw memory w = _wd(".wdEth0");
        bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(w));
        _withdrawFails(w, e, _pq(".wdEth0KeyB"), Treasury.InvalidPostQuantumSignature.selector); // wrong ML-DSA key
        _withdrawFails(w, e, "", Treasury.InvalidPostQuantumSignature.selector);
        bytes memory bad = _pq(".wdEth0");
        bad[100] ^= 0x01;
        _withdrawFails(w, e, bad, Treasury.InvalidPostQuantumSignature.selector);
    }

    function test_withdraw_expired_and_key_blob_mismatch() public {
        _fund(2 ether, 0);
        Auth.Withdraw memory w = _wd(".wdEth0");
        bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(w));
        bytes memory pq = _pq(".wdEth0");
        vm.warp(DEADLINE + 1);
        _withdrawFails(w, e, pq, Treasury.Expired.selector);
        vm.warp(DEADLINE); // inclusive
        vm.etch(t0.pkBlob(), hex"00");
        _withdrawFails(w, e, pq, Treasury.KeyDataMismatch.selector);
    }

    // =============================================================== cross-domain replay

    function test_replay_cross_chain_fails() public {
        _fund(2 ether, 0);
        Auth.Withdraw memory w = _wd(".wdEth0Chain1");
        // Signed for chain 1. On 31337 a valid ECDSA for this chain still cannot pass the PQ half.
        _withdrawFails(w, _ecdsa(ALICE_KEY, t0, Auth.hash(w)), _pq(".wdEth0Chain1"), Treasury.InvalidPostQuantumSignature.selector);
        // And a chain-31337 PQ signature is useless on chain 1.
        vm.chainId(1);
        _withdrawFails(w, _ecdsa(ALICE_KEY, t0, Auth.hash(w)), _pq(".wdEth0"), Treasury.InvalidPostQuantumSignature.selector);
    }

    function test_replay_cross_treasury_fails() public {
        vm.prank(alice);
        t1.depositETH{value: 2 ether}();
        Auth.Withdraw memory w = _wd(".wdEth0"); // signed for T0; T1 has the same owner, key and nonce
        bytes memory eT0 = _ecdsa(ALICE_KEY, t0, Auth.hash(w));
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t1.withdraw(w, eT0, _pq(".wdEth0"));
        bytes memory sig0 = _ecdsa(ALICE_KEY, t1, Auth.hash(w));
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t1.withdraw(w, sig0, _pq(".wdEth0"));
        assertEq(address(t1).balance, 2 ether);
    }

    function test_replay_cross_version_v1_fails() public {
        _fund(2 ether, 0);
        Auth.Withdraw memory w = _wd(".wdEth0");
        // v1 QuantumVault PQ message with identical fields, addressed to T0.
        _withdrawFails(w, _ecdsa(ALICE_KEY, t0, Auth.hash(w)), vm.parseJsonBytes(fx, ".v1FormatT0"), Treasury.InvalidPostQuantumSignature.selector);
        // v1 EIP-712 digest (name "QYRON Quantum Vault", version "1") with identical fields.
        AuthV1.Withdrawal memory w1 = AuthV1.Withdrawal(w.asset, w.recipient, w.amount, w.nonce, w.deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ALICE_KEY, AuthV1.digest(w1, block.chainid, address(t0)));
        _withdrawFails(w, abi.encodePacked(r, s, v), _pq(".wdEth0"), Treasury.InvalidClassicalSignature.selector);
    }

    function test_replay_cross_action_fails() public {
        // The nonce-0 AddAsset signatures cannot authorize a nonce-0 SetGuardian or Withdraw.
        _fund(2 ether, 0);
        bytes memory pqAdd = _pq(".addToken");
        Auth.SetGuardian memory g = Auth.SetGuardian(ATTACKER, 0, DEADLINE);
        bytes memory sig1 = _ecdsa(ALICE_KEY, t0, Auth.hash(g));
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.setGuardian(g, sig1, pqAdd);
        Auth.AddAsset memory aa = _aa(".addToken");
        bytes memory eAdd = _ecdsa(ALICE_KEY, t0, Auth.hash(aa));
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t0.setGuardian(g, eAdd, pqAdd);
        _withdrawFails(_wd(".wdEth0"), eAdd, pqAdd, Treasury.InvalidClassicalSignature.selector);
        assertEq(t0.guardian(), address(0));
    }

    // =============================================================== allowances

    function test_bootstrap_state() public {
        _bootstrap();
        assertEq(t0.allowanceCount(), 2);
        assertEq(t0.guardian(), guardian);
        assertEq(t0.tokenCap(TOKEN), MAX_TOKEN_CAP);
        Treasury.Allowance memory a = t0.getAllowance(0);
        assertEq(a.agent, agent);
        assertEq(a.recipients.length, 2);
        assertEq(a.periodStart, NOW);
    }

    function test_agent_spend_eth_and_token_within_bounds() public {
        _bootstrap();
        _fund(5 ether, 1_000 ether);
        vm.expectEmit(address(t0));
        emit AgentSpent(0, agent, R2, address(0), 1 ether, 1 ether, 1 ether);
        _spend(0, R2, 1 ether);
        _spend(1, R1, 100 ether);
        assertEq(R2.balance, 1 ether);
        assertEq(token.balanceOf(R1), 100 ether);
        assertEq(t0.nonce(), 4); // agent activity never touches the owner nonce
    }

    function test_agent_cannot_exceed_any_bound() public {
        _bootstrap();
        _fund(10 ether, 1_000 ether);
        vm.startPrank(agent);
        vm.expectRevert(Treasury.PerTxCapExceeded.selector);
        t0.agentSpend(0, R1, 1 ether + 1);
        vm.expectRevert(Treasury.BadRecipient.selector);
        t0.agentSpend(0, ATTACKER, 1);
        vm.expectRevert(Treasury.BadRecipient.selector);
        t0.agentSpend(1, R2, 1); // R2 is approved for allowance 0 only
        vm.expectRevert(Treasury.ZeroAmount.selector);
        t0.agentSpend(0, R1, 0);
        vm.expectRevert(Treasury.UnknownAllowance.selector);
        t0.agentSpend(2, R1, 1);
        t0.agentSpend(0, R1, 1 ether);
        t0.agentSpend(0, R1, 1 ether);
        vm.expectRevert(Treasury.PeriodCapExceeded.selector);
        t0.agentSpend(0, R1, 1);
        vm.stopPrank();
        // Wrong agent, owner and guardian cannot draw on the allowance.
        address[3] memory others = [alice, guardian, ATTACKER];
        for (uint256 i; i < 3; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(Treasury.NotAgent.selector);
            t0.agentSpend(0, R1, 1);
        }
    }

    function test_period_rollover_never_resets_lifetime_budget() public {
        _bootstrap();
        _fund(10 ether, 0);
        // periodCap 2, totalCap 5: 2 + 2 + 1 across three periods, then nothing.
        _spend(0, R1, 1 ether);
        _spend(0, R1, 1 ether);
        vm.warp(NOW + 1 days);
        _spend(0, R1, 1 ether);
        _spend(0, R1, 1 ether);
        vm.warp(NOW + 2 days);
        _spend(0, R1, 1 ether);
        assertEq(t0.spendable(0), 0);
        vm.warp(NOW + 3 days);
        vm.prank(agent);
        vm.expectRevert(Treasury.TotalCapExceeded.selector);
        t0.agentSpend(0, R1, 1);
        assertEq(t0.getAllowance(0).spentTotal, 5 ether);
        assertEq(R1.balance, 5 ether);
    }

    function test_period_boundary_is_exact() public {
        _bootstrap();
        _fund(10 ether, 0);
        _spend(0, R1, 1 ether);
        _spend(0, R1, 1 ether);
        vm.warp(NOW + 1 days - 1);
        vm.prank(agent);
        vm.expectRevert(Treasury.PeriodCapExceeded.selector);
        t0.agentSpend(0, R1, 1);
        vm.warp(NOW + 1 days);
        _spend(0, R1, 1 ether);
    }

    function test_expiry_boundary_is_inclusive() public {
        _bootstrap();
        _fund(10 ether, 0);
        vm.warp(EXPIRY);
        _spend(0, R1, 1 ether);
        vm.warp(EXPIRY + 1);
        vm.prank(agent);
        vm.expectRevert(Treasury.AllowanceExpired.selector);
        t0.agentSpend(0, R1, 1);
        assertEq(t0.spendable(0), 0);
    }

    function test_insufficient_balance_fails_closed() public {
        _bootstrap();
        _fund(0.5 ether, 0);
        vm.prank(agent);
        vm.expectRevert(Treasury.InsufficientBalance.selector);
        t0.agentSpend(0, R1, 1 ether);
        assertEq(t0.getAllowance(0).spentTotal, 0);
    }

    function test_modify_is_dual_signed_and_preserves_spent() public {
        _bootstrap();
        _fund(10 ether, 0);
        _spend(0, R1, 1 ether);
        _spend(0, R1, 1 ether);
        Auth.SetAllowance memory m = _sa(".modEth"); // periodCap 3, totalCap 10, later expiry
        bytes memory pq = _pq(".modEth");
        // Owner ECDSA alone (bad PQ) cannot expand authority.
        bytes memory sig2 = _ecdsa(ALICE_KEY, t0, Auth.hash(m));
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.setAllowance(m, sig2, "");
        // The agent or guardian cannot either, even with the owner's PQ signature.
        bytes memory sig3 = _ecdsa(AGENT_KEY, t0, Auth.hash(m));
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t0.setAllowance(m, sig3, pq);
        t0.setAllowance(m, _ecdsa(ALICE_KEY, t0, Auth.hash(m)), pq);
        Treasury.Allowance memory a = t0.getAllowance(0);
        assertEq(a.spentTotal, 2 ether);
        assertEq(a.spentInPeriod, 2 ether);
        assertEq(a.totalCap, 10 ether);
        _spend(0, R1, 1 ether); // the new period cap applies to the same period
        vm.prank(agent);
        vm.expectRevert(Treasury.PeriodCapExceeded.selector);
        t0.agentSpend(0, R1, 1);
    }

    function test_modify_cannot_change_agent_or_asset() public {
        _bootstrap();
        Auth.SetAllowance memory m = _sa(".modEth");
        m.agent = ATTACKER;
        vm.expectRevert(Treasury.InvalidAllowance.selector);
        t0.setAllowance(m, "", "");
        m = _sa(".modEth");
        m.asset = TOKEN;
        vm.expectRevert(Treasury.InvalidAllowance.selector);
        t0.setAllowance(m, "", "");
        m = _sa(".modEth");
        m.allowanceId = 5;
        vm.expectRevert(Treasury.UnknownAllowance.selector);
        t0.setAllowance(m, "", "");
    }

    function test_allowance_validation_rejects_unbounded_or_malformed() public {
        _bootstrap();
        for (uint256 i; i < 13; ++i) {
            Auth.SetAllowance memory a = _sa(".modEth");
            a.allowanceId = 2;
            bytes4 err = Treasury.InvalidAllowance.selector;
            if (i == 0) a.recipients = new address[](0);
            if (i == 1) a.recipients = new address[](9);
            if (i == 2) (a.recipients[0], a.recipients[1]) = (R2, R1); // unsorted
            if (i == 3) a.recipients[1] = R1; // duplicate
            if (i == 4) a.recipients[0] = address(0);
            if (i == 5) a.expiry = block.timestamp;
            if (i == 6) a.expiry = block.timestamp + 365 days + 1;
            if (i == 7) a.maxPerTx = a.periodCap + 1;
            if (i == 8) a.periodCap = a.totalCap + 1;
            if (i == 9) a.periodSeconds = 0;
            if (i == 10) a.agent = alice; // owner cannot be its own agent
            if (i == 11) a.maxPerTx = 0;
            if (i == 12) (a.asset, err) = (address(0x1234), Treasury.UnsupportedAsset.selector);
            vm.expectRevert(err);
            t0.setAllowance(a, "", "");
        }
        assertEq(t0.allowanceCount(), 2);
    }

    // =============================================================== revoke / freeze / guardian

    function test_revoke_is_owner_only_permanent_and_cannot_be_revived() public {
        _bootstrap();
        _fund(5 ether, 100 ether);
        vm.prank(guardian);
        vm.expectRevert(Treasury.NotOwner.selector);
        t0.revokeAllowance(0);
        vm.prank(agent);
        vm.expectRevert(Treasury.NotOwner.selector);
        t0.revokeAllowance(0);
        vm.prank(alice);
        t0.revokeAllowance(0);
        vm.prank(agent);
        vm.expectRevert(Treasury.AllowanceRevokedError.selector);
        t0.agentSpend(0, R1, 1);
        // A (stale) dual-signed modification cannot revive it.
        Auth.SetAllowance memory m = _sa(".modEth");
        bytes memory sig4 = _ecdsa(ALICE_KEY, t0, Auth.hash(m));
        vm.expectRevert(Treasury.AllowanceRevokedError.selector);
        t0.setAllowance(m, sig4, _pq(".modEth"));
        assertEq(t0.spendable(0), 0);
        _spend(1, R1, 1 ether); // other allowances are unaffected
    }

    function test_freeze_owner_or_guardian_only_blocks_agents_not_owner_exit() public {
        _bootstrap();
        _fund(5 ether, 0);
        vm.prank(ATTACKER);
        vm.expectRevert(Treasury.NotAuthorized.selector);
        t0.freeze();
        vm.prank(agent);
        vm.expectRevert(Treasury.NotAuthorized.selector);
        t0.freeze();
        vm.expectEmit(address(t0));
        emit Frozen(guardian, 1);
        vm.prank(guardian);
        t0.freeze();
        vm.prank(alice);
        t0.freeze(); // no-op: epoch does not churn
        assertEq(t0.freezeEpoch(), 1);
        vm.prank(agent);
        vm.expectRevert(Treasury.TreasuryFrozen.selector);
        t0.agentSpend(0, R1, 1);
        assertEq(t0.spendable(0), 0);
        // The owner's dual-signed withdrawal still works while frozen.
        Auth.Withdraw memory w = _wd(".wdEth4");
        t0.withdraw(w, _ecdsa(ALICE_KEY, t0, Auth.hash(w)), _pq(".wdEth4"));
        assertEq(R1.balance, 1 ether);
        assertTrue(t0.frozen());
    }

    function test_unfreeze_requires_both_owner_signatures_and_current_epoch() public {
        _bootstrap();
        _fund(5 ether, 0);
        Auth.Unfreeze memory u = _uf(".unfreeze1");
        vm.expectRevert(Treasury.NotFrozen.selector);
        t0.unfreeze(u, "", "");
        vm.prank(guardian);
        t0.freeze();
        // Guardian cannot unfreeze, even holding the owner's PQ signature.
        bytes memory sig5 = _ecdsa(GUARDIAN_KEY, t0, Auth.hash(u));
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t0.unfreeze(u, sig5, _pq(".unfreeze1"));
        bytes memory sig6 = _ecdsa(ALICE_KEY, t0, Auth.hash(u));
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.unfreeze(u, sig6, "");
        Auth.Unfreeze memory stale = Auth.Unfreeze(2, 4, DEADLINE);
        vm.expectRevert(Treasury.BadFreezeEpoch.selector);
        t0.unfreeze(stale, "", "");
        t0.unfreeze(u, _ecdsa(ALICE_KEY, t0, Auth.hash(u)), _pq(".unfreeze1"));
        assertFalse(t0.frozen());
        _spend(0, R1, 1 ether);
    }

    function test_guardian_cannot_withdraw_grant_or_set_guardian() public {
        _bootstrap();
        _fund(5 ether, 0);
        Auth.Withdraw memory w = _wd(".wdEth4");
        vm.startPrank(guardian);
        bytes memory sig7 = _ecdsa(GUARDIAN_KEY, t0, Auth.hash(w));
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t0.withdraw(w, sig7, _pq(".wdEth4"));
        Auth.SetAllowance memory m = _sa(".modEth");
        bytes memory sig8 = _ecdsa(GUARDIAN_KEY, t0, Auth.hash(m));
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t0.setAllowance(m, sig8, _pq(".modEth"));
        vm.expectRevert(Treasury.NotOwner.selector);
        t0.depositETH{value: 0}();
        vm.stopPrank();
        assertEq(address(t0).balance, 5 ether);
    }

    function test_set_guardian_rejects_owner_or_self() public {
        Auth.SetGuardian memory g = Auth.SetGuardian(alice, 0, DEADLINE);
        vm.expectRevert(Treasury.InvalidGuardian.selector);
        t0.setGuardian(g, "", "");
        g.guardian = address(t0);
        vm.expectRevert(Treasury.InvalidGuardian.selector);
        t0.setGuardian(g, "", "");
    }

    // =============================================================== deposits, assets, hostile tokens

    function test_deposits_owner_only_capped_and_direct_transfer_rejected() public {
        vm.prank(ATTACKER);
        vm.expectRevert(Treasury.NotOwner.selector);
        t0.depositETH();
        vm.prank(alice);
        vm.expectRevert(Treasury.CapExceeded.selector);
        t0.depositETH{value: ETH_CAP + 1}();
        vm.prank(alice);
        (bool ok,) = address(t0).call{value: 1}("");
        assertFalse(ok);
        vm.prank(alice);
        vm.expectRevert(Treasury.UnsupportedAsset.selector);
        t0.depositToken(TOKEN, 1); // not approved yet
    }

    function test_add_asset_validation() public {
        _bootstrap();
        Auth.AddAsset memory t = Auth.AddAsset(TOKEN, 1, 4, DEADLINE);
        vm.expectRevert(Treasury.InvalidAsset.selector); // already approved
        t0.addAsset(t, "", "");
        t.token = address(0x1234); // no code
        vm.expectRevert(Treasury.InvalidAsset.selector);
        t0.addAsset(t, "", "");
        t.token = address(new MockToken());
        t.cap = MAX_TOKEN_CAP + 1;
        vm.expectRevert(Treasury.CapExceeded.selector);
        t0.addAsset(t, "", "");
    }

    function test_hostile_token_modes_fail_closed_on_agent_spend() public {
        _bootstrap();
        _fund(0, 1_000 ether);
        MockToken.Mode[5] memory bad = [
            MockToken.Mode.ReturnFalse,
            MockToken.Mode.FeeOnTransfer,
            MockToken.Mode.Revert,
            MockToken.Mode.LyingBalance,
            MockToken.Mode.Reenter
        ];
        token.setReenterTarget(address(t0));
        for (uint256 i; i < bad.length; ++i) {
            token.setMode(bad[i]);
            vm.prank(agent);
            vm.expectRevert(Treasury.UnsupportedTokenBehavior.selector);
            t0.agentSpend(1, R1, 10 ether);
            assertEq(t0.getAllowance(1).spentTotal, 0);
        }
        token.setMode(MockToken.Mode.NoReturn); // "returns nothing" ERC-20s are supported
        _spend(1, R1, 10 ether);
        assertEq(token.balanceOf(R1), 10 ether);
    }

    function test_hostile_token_modes_fail_closed_on_deposit() public {
        _bootstrap();
        MockToken.Mode[4] memory bad =
            [MockToken.Mode.ReturnFalse, MockToken.Mode.FeeOnTransfer, MockToken.Mode.Revert, MockToken.Mode.LyingBalance];
        for (uint256 i; i < bad.length; ++i) {
            token.setMode(bad[i]);
            vm.prank(alice);
            vm.expectRevert(Treasury.UnsupportedTokenBehavior.selector);
            t0.depositToken(TOKEN, 10 ether);
        }
        assertEq(token.balanceOf(address(t0)), 0);
    }

    function test_reentrant_eth_recipient_cannot_reenter() public {
        _bootstrap();
        _fund(5 ether, 0);
        vm.etch(R1, address(new ReenteringRecipient(t0)).code);
        vm.prank(agent);
        vm.expectRevert(Treasury.TransferFailed.selector);
        t0.agentSpend(0, R1, 1 ether);
        assertEq(t0.getAllowance(0).spentTotal, 0);
        assertEq(address(t0).balance, 5 ether);
    }

    function test_failed_transfer_rolls_back_accounting() public {
        _bootstrap();
        _fund(5 ether, 0);
        vm.etch(R2, address(new RevertingRecipient()).code);
        vm.prank(agent);
        vm.expectRevert(Treasury.TransferFailed.selector);
        t0.agentSpend(0, R2, 1 ether);
        Treasury.Allowance memory a = t0.getAllowance(0);
        assertEq(a.spentTotal + a.spentInPeriod, 0);
    }

    function test_forced_eth_does_not_change_allowance_accounting() public {
        _bootstrap();
        _fund(1 ether, 0);
        new ForceSend{value: 3 ether}(payable(address(t0)));
        assertEq(address(t0).balance, 4 ether);
        _spend(0, R1, 1 ether);
        _spend(0, R1, 1 ether);
        assertEq(t0.getAllowance(0).spentTotal, 2 ether);
        vm.prank(agent);
        vm.expectRevert(Treasury.PeriodCapExceeded.selector);
        t0.agentSpend(0, R1, 1);
    }

    // =============================================================== EIP-7702 (QF-31)

    function test_eip7702_delegated_owner_agent_and_recipient() public {
        Delegate7702 impl = new Delegate7702();
        vm.signAndAttachDelegation(address(impl), ALICE_KEY);
        vm.signAndAttachDelegation(address(impl), AGENT_KEY);
        vm.etch(R1, address(impl).code); // smart-account-like recipient with code
        assertGt(alice.code.length, 0);
        assertGt(agent.code.length, 0);
        // Dual-signed owner ops still verify via ecrecover (no ERC-1271 path exists or is needed).
        _bootstrap();
        // Owner deposits through its own delegated account (self-call), agent spends through its account.
        vm.prank(alice);
        Delegate7702(payable(alice)).exec{value: 3 ether}(address(t0), abi.encodeCall(Treasury.depositETH, ()));
        vm.prank(agent);
        Delegate7702(payable(agent)).exec(address(t0), abi.encodeCall(Treasury.agentSpend, (0, R1, 1 ether)));
        assertEq(R1.balance, 1 ether);
        // A delegated owner can still restrict (freeze) but restriction is all it can do without both signatures.
        vm.prank(alice);
        Delegate7702(payable(alice)).exec(address(t0), abi.encodeCall(Treasury.freeze, ()));
        assertTrue(t0.frozen());
    }

    // =============================================================== fuzz

    function testFuzz_agent_spend_never_exceeds_caps(uint256[6] memory amounts, uint256[6] memory gaps) public {
        _bootstrap();
        _fund(10 ether, 0);
        uint256 paid;
        for (uint256 i; i < 6; ++i) {
            vm.warp(block.timestamp + bound(gaps[i], 0, 2 days));
            uint256 amt = bound(amounts[i], 1, 1.5 ether);
            uint256 before = R1.balance;
            vm.prank(agent);
            try t0.agentSpend(0, R1, amt) {
                paid += amt;
                assertEq(R1.balance, before + amt);
            } catch {}
            Treasury.Allowance memory a = t0.getAllowance(0);
            assertLe(a.spentInPeriod, a.periodCap);
            assertLe(a.spentTotal, a.totalCap);
            assertEq(a.spentTotal, paid);
        }
        assertLe(paid, 5 ether);
    }

    function testFuzz_unapproved_recipient_always_rejected(address r) public {
        vm.assume(r != R1 && r != R2);
        _bootstrap();
        _fund(5 ether, 0);
        vm.prank(agent);
        vm.expectRevert(Treasury.BadRecipient.selector);
        t0.agentSpend(0, r, 1);
    }

    function testFuzz_non_agent_always_rejected(address caller) public {
        vm.assume(caller != agent);
        _bootstrap();
        _fund(5 ether, 0);
        vm.prank(caller);
        vm.expectRevert(Treasury.NotAgent.selector);
        t0.agentSpend(0, R1, 1);
    }
}
