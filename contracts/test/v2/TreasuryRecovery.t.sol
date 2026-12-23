// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {TreasuryBase} from "./TreasuryBase.sol";
import {VeythTreasury as Treasury} from "../../src/VeythTreasury.sol";
import {VeythTreasuryFactory as TFactory} from "../../src/VeythTreasuryFactory.sol";
import {VeythAuth as Auth} from "../../src/VeythAuth.sol";

/// Key rotation and time-delayed recovery on a fresh T0, with genuine ML-DSA-44 signatures by keys A and B.
contract TreasuryRecoveryTest is TreasuryBase {
    uint256 internal constant RECOVERY_KEY = 0x5ec0;
    address internal rec;
    bytes internal pkB;
    bytes32 internal fpA;
    bytes32 internal fpB;

    function setUp() public override {
        super.setUp();
        rec = vm.addr(RECOVERY_KEY);
        assertEq(rec, vm.parseJsonAddress(fx, ".addresses.RECOVERY"));
        pkB = vm.parseJsonBytes(fx, ".pkB");
        (fpA, fpB) = (keccak256(pkA), keccak256(pkB));
        vm.prank(alice);
        t0.depositETH{value: 5 ether}();
    }

    function _sr(string memory key) internal view returns (Auth.SetRecovery memory r) {
        r = Auth.SetRecovery(
            vm.parseJsonAddress(fx, _s(key, "recovery")),
            vm.parseJsonBytes32(fx, _s(key, "keyFingerprint")),
            _u(key, "delay"),
            _u(key, "nonce"),
            _u(key, "deadline")
        );
    }

    function _st(string memory key) internal view returns (Auth.StartRecovery memory r) {
        r = Auth.StartRecovery(
            vm.parseJsonAddress(fx, _s(key, "newOwner")),
            vm.parseJsonBytes32(fx, _s(key, "newKeyFingerprint")),
            _u(key, "recoveryEpoch"),
            _u(key, "deadline")
        );
    }

    function _setRec(string memory key) internal {
        Auth.SetRecovery memory r = _sr(key);
        t0.setRecovery(r, _ecdsa(ALICE_KEY, t0, Auth.hash(r)), _pq(key));
    }

    function _start(string memory key) internal {
        Auth.StartRecovery memory r = _st(key);
        bytes memory sig = _pq(key);
        vm.prank(rec);
        t0.startRecovery(r, pkB, sig);
    }

    function _rotate() internal {
        Auth.RotateKey memory k = Auth.RotateKey(fpB, 0, DEADLINE);
        t0.rotateKey(k, pkB, _ecdsa(ALICE_KEY, t0, Auth.hash(k)), _pq(".rotate0"), _pq(".rotate0New"));
    }

    function _wd(string memory key, uint256 signer) internal {
        Auth.Withdraw memory w = _wd(key);
        t0.withdraw(w, _ecdsa(signer, t0, Auth.hash(w)), _pq(key));
    }

    // ------------------------------------------------------------ TS parity

    function test_typescript_parity() public view {
        Auth.RotateKey memory k = Auth.RotateKey(fpB, 0, DEADLINE);
        assertEq(Auth.hash(k), vm.parseJsonBytes32(fx, ".rotate0.structHash"));
        assertEq(t0.authDigest(Auth.hash(k)), vm.parseJsonBytes32(fx, ".rotate0.digest"));
        assertEq(t0.authPqMessage(Auth.OP_ROTATE_KEY, Auth.hash(k)), vm.parseJsonBytes(fx, ".rotate0.pqMessage"));
        Auth.SetRecovery memory r = _sr(".setRec0");
        assertEq(Auth.hash(r), vm.parseJsonBytes32(fx, ".setRec0.structHash"));
        assertEq(t0.authPqMessage(Auth.OP_SET_RECOVERY, Auth.hash(r)), vm.parseJsonBytes(fx, ".setRec0.pqMessage"));
        Auth.StartRecovery memory s = _st(".startRec1");
        assertEq(Auth.hash(s), vm.parseJsonBytes32(fx, ".startRec1.structHash"));
        assertEq(t0.authPqMessage(Auth.OP_START_RECOVERY, Auth.hash(s)), vm.parseJsonBytes(fx, ".startRec1.pqMessage"));
    }

    // ------------------------------------------------------------ rotation

    function test_rotate_replaces_key_at_once() public {
        uint256 g = gasleft();
        _rotate();
        console.log("rotateKey (new blob)  ", g - gasleft());
        assertEq(t0.pkFingerprint(), fpB);
        assertEq(t0.pkBlob(), registry.blobOf(fpB));
        assertEq(t0.owner(), alice);
        assertEq(t0.nonce(), 1);
        // the old key is dead, the new one works
        Auth.Withdraw memory w = _wd(".wdEth1KeyA");
        bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(w));
        bytes memory bad = _pq(".wdEth1KeyA");
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.withdraw(w, e, bad);
        _wd(".wdEth1KeyB", ALICE_KEY);
        assertEq(R1.balance, 1 ether);
        // the other treasury of the same owner keeps its own key
        assertEq(t1.pkFingerprint(), fpA);
    }

    function test_rotate_needs_all_three_signatures() public {
        Auth.RotateKey memory k = Auth.RotateKey(fpB, 0, DEADLINE);
        bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(k));
        bytes memory eBad = _ecdsa(AGENT_KEY, t0, Auth.hash(k));
        bytes memory a = _pq(".rotate0");
        bytes memory b = _pq(".rotate0New");
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t0.rotateKey(k, pkB, eBad, a, b);
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.rotateKey(k, pkB, e, b, b); // new key cannot stand in for the current one
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.rotateKey(k, pkB, e, a, a); // nobody proved they hold the new key
        assertEq(t0.nonce(), 0);
        assertEq(t0.pkFingerprint(), fpA);
    }

    function test_rotate_rejects_other_or_same_key_and_replay() public {
        Auth.RotateKey memory k = Auth.RotateKey(fpB, 0, DEADLINE);
        bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(k));
        bytes memory a = _pq(".rotate0");
        bytes memory b = _pq(".rotate0New");
        vm.expectRevert(Treasury.InvalidKey.selector);
        t0.rotateKey(k, pkA, e, a, b);
        Auth.RotateKey memory same = Auth.RotateKey(fpA, 0, DEADLINE);
        vm.expectRevert(Treasury.InvalidKey.selector);
        t0.rotateKey(same, pkA, e, a, a);
        t0.rotateKey(k, pkB, e, a, b);
        vm.expectRevert(Treasury.InvalidKey.selector);
        t0.rotateKey(k, pkB, e, a, b);
    }

    // ------------------------------------------------------------ recovery settings

    function test_setRecovery_bounds() public {
        for (uint256 i; i < 2; ++i) {
            string memory key = i == 0 ? ".setRecShort0" : ".setRecOwner0";
            Auth.SetRecovery memory r = _sr(key);
            bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(r));
            bytes memory p = _pq(key);
            vm.expectRevert(Treasury.InvalidRecovery.selector);
            t0.setRecovery(r, e, p);
        }
        Auth.SetRecovery memory half = Auth.SetRecovery(address(0), fpB, 0, 0, DEADLINE);
        vm.expectRevert(Treasury.InvalidRecovery.selector);
        t0.setRecovery(half, "", "");
        Auth.SetRecovery memory long = Auth.SetRecovery(rec, fpB, 90 days + 1, 0, DEADLINE);
        vm.expectRevert(Treasury.InvalidRecovery.selector);
        t0.setRecovery(long, "", "");
        Auth.SetRecovery memory noKey = Auth.SetRecovery(rec, 0, 7 days, 0, DEADLINE);
        vm.expectRevert(Treasury.InvalidRecovery.selector);
        t0.setRecovery(noKey, "", "");
    }

    function test_setRecovery_needs_both_signatures() public {
        Auth.SetRecovery memory r = _sr(".setRec0");
        bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(r));
        bytes memory p = _pq(".setRec0");
        vm.prank(alice);
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.setRecovery(r, e, "");
        vm.prank(alice);
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t0.setRecovery(r, "", p);
    }

    // ------------------------------------------------------------ taking over

    function test_recovery_full_path() public {
        _setRec(".setRec0");
        uint256 g = gasleft();
        _start(".startRec1");
        console.log("startRecovery (new blob)", g - gasleft());
        assertEq(t0.recoveryReadyAt(), block.timestamp + 7 days);
        assertEq(t0.owner(), alice);
        assertEq(t0.pkFingerprint(), fpA);

        vm.warp(t0.recoveryReadyAt() - 1);
        vm.prank(rec);
        vm.expectRevert(Treasury.RecoveryNotReady.selector);
        t0.finishRecovery();
        vm.warp(t0.recoveryReadyAt());
        vm.prank(rec);
        t0.finishRecovery();

        assertEq(t0.owner(), rec);
        assertEq(t0.pkFingerprint(), fpB);
        assertEq(t0.nonce(), 2);
        assertTrue(t0.frozen());
        assertEq(t0.recovery(), address(0));
        assertEq(t0.recoveryReadyAt(), 0);
        address[] memory list = tf.treasuriesOf(rec);
        assertEq(list.length, 1);
        assertEq(list[0], address(t0));

        // new pair works, old owner is out
        _wd(".wdEth2KeyB", RECOVERY_KEY);
        assertEq(R1.balance, 1 ether);
        vm.prank(alice);
        vm.expectRevert(Treasury.NotOwner.selector);
        t0.depositETH{value: 1}();
        vm.prank(rec);
        vm.expectRevert(Treasury.NotRecovery.selector);
        t0.finishRecovery();
    }

    function test_recovery_freezes_agents_until_new_owner_unfreezes() public {
        _setRec(".setRec0");
        _start(".startRec1");
        vm.warp(t0.recoveryReadyAt());
        vm.prank(rec);
        t0.finishRecovery();
        Auth.Unfreeze memory u = _uf(".unfreezeB2");
        bytes memory old = _ecdsa(ALICE_KEY, t0, Auth.hash(u));
        bytes memory e = _ecdsa(RECOVERY_KEY, t0, Auth.hash(u));
        bytes memory p = _pq(".unfreezeB2");
        vm.expectRevert(Treasury.InvalidClassicalSignature.selector);
        t0.unfreeze(u, old, p);
        t0.unfreeze(u, e, p);
        assertFalse(t0.frozen());
    }

    /// A forged or stolen wallet key alone (the quantum threat to ECDSA) cannot even start the clock.
    function test_recovery_wallet_without_its_pq_key_is_useless() public {
        _setRec(".setRec0");
        Auth.StartRecovery memory s = _st(".startRec1");
        bytes memory wrong = _pq(".startRec1KeyA");
        vm.startPrank(rec);
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.startRecovery(s, pkB, wrong);
        vm.expectRevert(Treasury.InvalidPostQuantumSignature.selector);
        t0.startRecovery(s, pkB, "");
        vm.expectRevert(Treasury.InvalidKey.selector);
        t0.startRecovery(s, pkA, wrong);
        vm.expectRevert(Treasury.RecoveryNotStarted.selector);
        t0.finishRecovery();
        vm.stopPrank();
    }

    function test_recovery_only_by_named_wallet() public {
        Auth.StartRecovery memory s = _st(".startRec1");
        bytes memory p = _pq(".startRec1");
        vm.prank(rec);
        vm.expectRevert(Treasury.NotRecovery.selector); // nothing configured
        t0.startRecovery(s, pkB, p);
        vm.prank(address(0));
        vm.expectRevert(Treasury.RecoveryNotStarted.selector);
        t0.finishRecovery();
        _setRec(".setRec0");
        for (uint256 i; i < 3; ++i) {
            vm.prank(i == 0 ? ATTACKER : i == 1 ? alice : agent);
            vm.expectRevert(Treasury.NotRecovery.selector);
            t0.startRecovery(s, pkB, p);
        }
        _start(".startRec1");
        vm.prank(rec);
        vm.expectRevert(Treasury.RecoveryAlreadyStarted.selector); // cannot restart the clock either
        t0.startRecovery(s, pkB, p);
        vm.warp(t0.recoveryReadyAt());
        vm.prank(ATTACKER);
        vm.expectRevert(Treasury.NotRecovery.selector);
        t0.finishRecovery();
    }

    function test_owner_cancels_and_old_start_signature_is_dead() public {
        _setRec(".setRec0");
        _start(".startRec1");
        vm.warp(t0.recoveryReadyAt() + 1);
        _setRec(".clearRec1"); // even after the wait, until it is finished
        assertEq(t0.recoveryReadyAt(), 0);
        vm.prank(rec);
        vm.expectRevert(Treasury.NotRecovery.selector);
        t0.finishRecovery();
        // the same wallet and key are named again: the first start signature must not work a second time
        _setRec(".setRec2");
        Auth.StartRecovery memory s = _st(".startRec1");
        bytes memory p = _pq(".startRec1");
        vm.prank(rec);
        vm.expectRevert(Treasury.InvalidRecovery.selector);
        t0.startRecovery(s, pkB, p);
        _start(".startRec3");
        assertGt(t0.recoveryReadyAt(), 0);
    }

    function test_owner_keeps_control_while_waiting() public {
        _setRec(".setRec0");
        _start(".startRec1");
        _wd(".wdEth1KeyA", ALICE_KEY);
        assertEq(R1.balance, 1 ether);
    }

    function test_start_expires() public {
        _setRec(".setRec0");
        Auth.StartRecovery memory s = _st(".startRec1");
        bytes memory p = _pq(".startRec1");
        vm.warp(DEADLINE + 1);
        vm.prank(rec);
        vm.expectRevert(Treasury.Expired.selector);
        t0.startRecovery(s, pkB, p);
    }

    function test_recordOwner_only_from_treasuries() public {
        vm.prank(ATTACKER);
        vm.expectRevert(TFactory.NotTreasury.selector);
        tf.recordOwner(ATTACKER);
    }
}
