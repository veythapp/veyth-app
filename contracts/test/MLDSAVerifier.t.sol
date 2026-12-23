// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/Test.sol";
import {VerifierBase} from "./VerifierBase.sol";
import {QyronWithdrawalAuth as Auth} from "./legacy/QyronWithdrawalAuth.sol";

/// Real EVM ML-DSA-44 verification: NIST ACVP vectors, engine interop, and rejection cases.
contract MLDSAVerifierTest is VerifierBase {
    string internal acvp;
    string internal interop;
    address internal blobA;
    address internal blobB;
    bytes internal sigA;
    Auth.Withdrawal internal w;
    uint256 internal chainId;
    address internal vault;

    function setUp() public override {
        super.setUp();
        acvp = vm.readFile("test/fixtures/acvp_onchain.json");
        interop = vm.readFile("test/fixtures/interop.json");
        blobA = deployRaw(vm.parseJsonBytes(interop, ".blobA"));
        blobB = deployRaw(vm.parseJsonBytes(interop, ".blobB"));
        sigA = vm.parseJsonBytes(interop, ".signature");
        chainId = vm.parseJsonUint(interop, ".intent.chainId");
        vault = vm.parseJsonAddress(interop, ".intent.vault");
        w = Auth.Withdrawal({
            asset: vm.parseJsonAddress(interop, ".intent.asset"),
            recipient: vm.parseJsonAddress(interop, ".intent.recipient"),
            amount: vm.parseJsonUint(interop, ".intent.amount"),
            nonce: vm.parseJsonUint(interop, ".intent.nonce"),
            deadline: vm.parseJsonUint(interop, ".intent.deadline")
        });
    }

    function _msg(Auth.Withdrawal memory x, uint256 cid, address v) internal pure returns (bytes memory) {
        return Auth.pqMessage(x, cid, v);
    }

    // ---------------------------------------------------------------- NIST ACVP
    function test_acvp_vectors_onchain() public {
        string[] memory names = vm.parseJsonStringArray(acvp, ".names");
        bytes[] memory blobs = vm.parseJsonBytesArray(acvp, ".blobs");
        bytes[] memory msgs = vm.parseJsonBytesArray(acvp, ".messages");
        bytes[] memory sigs = vm.parseJsonBytesArray(acvp, ".signatures");
        bool[] memory exp = vm.parseJsonBoolArray(acvp, ".expected");
        assertEq(names.length, 9);
        uint256 positives;
        for (uint256 i; i < names.length; ++i) {
            address b = deployRaw(blobs[i]);
            bool ok = verifier.verify(b, msgs[i], sigs[i]);
            assertEq(ok, exp[i], names[i]);
            if (exp[i]) positives++;
        }
        assertEq(positives, 7);
    }

    // ------------------------------------------------- engine <-> EVM interop
    function test_interop_solidity_message_equals_ts_message() public view {
        assertEq(_msg(w, chainId, vault), vm.parseJsonBytes(interop, ".pqMessage"));
    }

    function test_interop_engine_signature_accepted() public view {
        assertTrue(verifier.verify(blobA, _msg(w, chainId, vault), sigA));
    }

    function test_reject_modified_recipient() public view {
        Auth.Withdrawal memory x = w;
        x.recipient = address(uint160(x.recipient) ^ 1);
        assertFalse(verifier.verify(blobA, _msg(x, chainId, vault), sigA));
    }

    function test_reject_modified_amount() public view {
        Auth.Withdrawal memory x = w;
        x.amount += 1;
        assertFalse(verifier.verify(blobA, _msg(x, chainId, vault), sigA));
    }

    function test_reject_modified_asset() public view {
        Auth.Withdrawal memory x = w;
        x.asset = address(0xdead);
        assertFalse(verifier.verify(blobA, _msg(x, chainId, vault), sigA));
    }

    function test_reject_modified_chainId() public view {
        assertFalse(verifier.verify(blobA, _msg(w, 1, vault), sigA));
    }

    function test_reject_modified_vault() public view {
        assertFalse(verifier.verify(blobA, _msg(w, chainId, address(uint160(vault) + 1)), sigA));
    }

    function test_reject_modified_nonce() public view {
        Auth.Withdrawal memory x = w;
        x.nonce += 1;
        assertFalse(verifier.verify(blobA, _msg(x, chainId, vault), sigA));
    }

    function test_reject_modified_deadline() public view {
        Auth.Withdrawal memory x = w;
        x.deadline += 1;
        assertFalse(verifier.verify(blobA, _msg(x, chainId, vault), sigA));
    }

    function test_reject_modified_operation_word() public view {
        bytes memory m = _msg(w, chainId, vault);
        m[95] = 0x02;
        assertFalse(verifier.verify(blobA, m, sigA));
    }

    function test_reject_incorrect_public_key() public view {
        assertFalse(verifier.verify(blobB, _msg(w, chainId, vault), sigA));
    }

    function test_reject_flipped_signature_bytes() public view {
        bytes memory m = _msg(w, chainId, vault);
        uint256[7] memory idx = [uint256(0), 31, 32, 1000, 2335, 2336, 2419];
        for (uint256 i; i < idx.length; ++i) {
            bytes memory s = bytes.concat(sigA);
            s[idx[i]] = bytes1(uint8(s[idx[i]]) ^ 1);
            assertFalse(verifier.verify(blobA, m, s));
        }
    }

    function test_reject_malformed_signature_lengths() public view {
        bytes memory m = _msg(w, chainId, vault);
        bytes memory truncated = new bytes(2419);
        for (uint256 i; i < 2419; ++i) truncated[i] = sigA[i];
        assertFalse(verifier.verify(blobA, m, truncated));
        assertFalse(verifier.verify(blobA, m, bytes.concat(sigA, hex"00")));
        assertFalse(verifier.verify(blobA, m, ""));
        assertFalse(verifier.verify(blobA, m, new bytes(2420)));
    }

    function test_reject_malformed_public_key_blobs() public {
        bytes memory m = _msg(w, chainId, vault);
        bytes memory blob = vm.parseJsonBytes(interop, ".blobA");
        // truncated blob
        bytes memory shortBlob = new bytes(blob.length - 1);
        for (uint256 i; i < shortBlob.length; ++i) shortBlob[i] = blob[i];
        assertFalse(verifier.verify(deployRaw(shortBlob), m, sigA));
        // oversized blob
        assertFalse(verifier.verify(deployRaw(bytes.concat(blob, hex"00")), m, sigA));
        // corrupted tr byte (blob of a different key binding)
        bytes memory bad = bytes.concat(blob);
        bad[5] = bytes1(uint8(bad[5]) ^ 1);
        assertFalse(verifier.verify(deployRaw(bad), m, sigA));
        // account without code / EOA
        assertFalse(verifier.verify(address(0xBEEF), m, sigA));
    }

    function testFuzz_reject_random_message(bytes calldata m) public view {
        vm.assume(keccak256(m) != keccak256(_msg(w, chainId, vault)));
        assertFalse(verifier.verify(blobA, m, sigA));
    }
}
