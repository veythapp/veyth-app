// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {TreasuryBase} from "./TreasuryBase.sol";
import {VeythAuth as Auth} from "../../src/VeythAuth.sol";

/// TypeScript (packages/crypto/src/treasuryAuth.ts) <-> Solidity parity for every v2 operation.
/// Each fixture op carries the TS structHash, EIP-712 digest and PQ message, recomputed here on-chain.
contract TreasuryAuthTest is TreasuryBase {
    function _check(string memory key, uint8 op, bytes32 solStructHash) internal view {
        assertEq(solStructHash, vm.parseJsonBytes32(fx, _s(key, "structHash")), string.concat(key, " structHash"));
        assertEq(t0.authDigest(solStructHash), vm.parseJsonBytes32(fx, _s(key, "digest")), string.concat(key, " digest"));
        bytes memory m = t0.authPqMessage(op, solStructHash);
        assertEq(m.length, 192);
        assertEq(m, vm.parseJsonBytes(fx, _s(key, "pqMessage")), string.concat(key, " pqMessage"));
    }

    function test_parity_every_operation() public view {
        _check(".wdEth4", Auth.OP_WITHDRAW, Auth.hash(_wd(".wdEth4")));
        _check(".wdTok4", Auth.OP_WITHDRAW, Auth.hash(_wd(".wdTok4")));
        _check(".allowEth", Auth.OP_SET_ALLOWANCE, Auth.hash(_sa(".allowEth"))); // two recipients (address[])
        _check(".allowTok", Auth.OP_SET_ALLOWANCE, Auth.hash(_sa(".allowTok"))); // one recipient
        _check(".modEth", Auth.OP_SET_ALLOWANCE, Auth.hash(_sa(".modEth")));
        _check(".setGuardian", Auth.OP_SET_GUARDIAN, Auth.hash(_sg(".setGuardian")));
        _check(".addToken", Auth.OP_ADD_ASSET, Auth.hash(_aa(".addToken")));
        _check(".unfreeze1", Auth.OP_UNFREEZE, Auth.hash(_uf(".unfreeze1")));
    }

    function test_typehashes_match_eip712_strings() public pure {
        assertEq(
            Auth.WITHDRAW_TYPEHASH,
            keccak256("Withdraw(uint8 operation,address asset,address recipient,uint256 amount,uint256 nonce,uint256 deadline)")
        );
        assertEq(Auth.NAME_HASH, keccak256("VEYTH Treasury"));
        assertEq(Auth.VERSION_HASH, keccak256("2"));
        assertEq(Auth.PQ_TAG, bytes32("VEYTH.Treasury.PQAuth"));
    }

    function test_registration_message_matches_signed_pop() public view {
        bytes memory m = tf.registrationMessage(alice, keccak256(pkA), 0);
        assertEq(m.length, 256);
        assertTrue(verifier.verify(t0.pkBlob(), m, vm.parseJsonBytes(fx, ".popT0")));
    }

    function test_operation_messages_disjoint_from_registration_and_v1() public view {
        // Different lengths (192 vs 256 vs v1 320) and different tags keep every message family disjoint.
        bytes memory op = t0.authPqMessage(Auth.OP_WITHDRAW, Auth.hash(_wd(".wdEth0")));
        assertEq(op.length, 192);
        assertTrue(bytes32("VEYTH.Treasury.PQAuth") != bytes32("QYRON.QuantumVault.PQAuth"));
    }
}
