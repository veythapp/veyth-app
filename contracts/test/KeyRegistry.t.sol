// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/Test.sol";
import {VerifierBase} from "./VerifierBase.sol";
import {KeyRegistry} from "../src/KeyRegistry.sol";

/// On-chain prepare(pk) must equal the TypeScript port byte for byte, for NIST and engine keys.
contract KeyRegistryTest is VerifierBase {
    KeyRegistry internal reg;
    string internal interop;

    function setUp() public override {
        super.setUp();
        reg = new KeyRegistry(helper);
        interop = vm.readFile("test/fixtures/interop.json");
    }

    function test_prepare_matches_typescript_engine_key() public view {
        bytes memory pk = vm.parseJsonBytes(interop, ".publicKey");
        assertEq(reg.prepare(pk), vm.parseJsonBytes(interop, ".blobA"));
    }

    function test_prepare_matches_typescript_for_nist_keys() public view {
        string memory k = vm.readFile("test/fixtures/registry_keys.json");
        bytes[] memory pks = vm.parseJsonBytesArray(k, ".publicKeys");
        bytes[] memory blobs = vm.parseJsonBytesArray(k, ".blobs");
        assertGt(pks.length, 0);
        for (uint256 i; i < pks.length; ++i) assertEq(reg.prepare(pks[i]), blobs[i]);
    }

    function test_register_deploys_blob_that_verifies_engine_signature() public {
        bytes memory pk = vm.parseJsonBytes(interop, ".publicKey");
        uint256 g = gasleft();
        address blob = reg.register(pk);
        console2.log("register() gas (derive + deploy)", g - gasleft());
        assertEq(blob.code.length, 20545);
        assertEq(blob.code, vm.parseJsonBytes(interop, ".blobA"));
        assertEq(reg.blobOf(keccak256(pk)), blob);
        assertTrue(verifier.verify(blob, vm.parseJsonBytes(interop, ".pqMessage"), vm.parseJsonBytes(interop, ".signature")));
        // dedupe: second registration returns the same blob without redeploying
        assertEq(reg.register(pk), blob);
    }

    function test_rejects_wrong_lengths() public {
        bytes memory pk = vm.parseJsonBytes(interop, ".publicKey");
        vm.expectRevert(KeyRegistry.InvalidPublicKeyLength.selector);
        reg.register(bytes.concat(pk, hex"00"));
        bytes memory short = new bytes(1311);
        vm.expectRevert(KeyRegistry.InvalidPublicKeyLength.selector);
        reg.register(short);
        vm.expectRevert(KeyRegistry.InvalidPublicKeyLength.selector);
        reg.register("");
    }

    function test_rejects_degenerate_keys_t1_zero_and_max() public {
        bytes memory pk = vm.parseJsonBytes(interop, ".publicKey");
        bytes memory zero = bytes.concat(pk);
        bytes memory ones = bytes.concat(pk);
        for (uint256 i = 32; i < 1312; ++i) {
            zero[i] = 0x00;
            ones[i] = 0xff;
        }
        vm.expectRevert(KeyRegistry.DegeneratePublicKey.selector);
        reg.register(zero);
        vm.expectRevert(KeyRegistry.DegeneratePublicKey.selector);
        reg.register(ones);
    }

    function test_rejects_bad_helper() public {
        vm.expectRevert(KeyRegistry.BadHelper.selector);
        new KeyRegistry(address(0xBEEF));
    }

    // Construct canonical 10-bit packed coefficients, without claiming honest KeyGen.
    function _syntheticKey(uint256 count, uint256 value) internal pure returns (bytes memory pk) {
        pk = new bytes(1312);
        for (uint256 i; i < count; ++i) {
            uint256 bit = i * 10;
            uint256 off = 32 + bit / 8;
            uint256 word = value << (bit % 8);
            pk[off] |= bytes1(uint8(word));
            pk[off + 1] |= bytes1(uint8(word >> 8));
            if (bit % 8 > 6) pk[off + 2] |= bytes1(uint8(word >> 16));
        }
    }

    function test_spread_floor_exact_boundary_and_lifts() public {
        vm.expectRevert(KeyRegistry.DegeneratePublicKey.selector);
        reg.prepare(_syntheticKey(511, 512));
        // Exactly 512 qualifying coefficients is accepted; this does not prove seed provenance.
        assertEq(reg.prepare(_syntheticKey(512, 512)).length, 20545);
        vm.expectRevert(KeyRegistry.DegeneratePublicKey.selector);
        reg.prepare(_syntheticKey(1024, 11)); // 11*8192 = 90112 <= gamma2
        assertEq(reg.prepare(_syntheticKey(1024, 12)).length, 20545);
        assertEq(reg.prepare(_syntheticKey(1024, 1011)).length, 20545);
        vm.expectRevert(KeyRegistry.DegeneratePublicKey.selector);
        reg.prepare(_syntheticKey(1024, 1012)); // centred lift = 90113 <= gamma2
    }
}
