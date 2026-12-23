// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {f1600Fast170, shake256Batch170} from "./vendor/fireblocks-mldsa/FastKeccak170.sol";

/// @title KeyRegistry — on-chain derivation of MLDSA44Verifier key blobs
/// @notice Takes the canonical 1,312-byte FIPS 204 ML-DSA-44 public key, rejects degenerate keys,
///         computes prepare(pk) ON-CHAIN (tr = SHAKE256(pk,64), t1hat = NTT(t1 * 2^13),
///         Ahat = ExpandA(rho) via SHAKE128) and deploys it with CREATE2 (salt = keccak256(pk)).
///         The blob is therefore never supplied by a client: verifier data consistency with the
///         public key is a contract guarantee (vendored verifier docs/SAFETY.md §3.1 shape (a)).
///         Byte layout identical to fireblocks prepare/prepare.py and packages/crypto/src/evmKeyBlob.ts.
/// @dev Permissionless and stateless apart from the dedupe map; there is no owner.
contract KeyRegistry {
    uint256 internal constant Q = 8380417;
    uint256 internal constant GAMMA2 = 95232; // (q-1)/88
    uint256 internal constant PK_BYTES = 1312;
    uint256 internal constant BLOB_BYTES = 20545;
    /// keccak256 of helpers/f1600_170.hex — same constant the verifier pins.
    bytes32 internal constant F1600_CODEHASH = 0x4afb4435879cdf8e50474c7aab2bc3a679caed432550ad6dba64f509309a817b;
    /// zetas[i] = 1753^brv8(i) mod q, 3 bytes big-endian each (FIPS 204 Alg. 41 table).
    bytes internal constant ZETAS =
        hex"000001495e023975673965694f062b53df734fe0334f066b76b1ae360dd528edb0207fe439728370894a0881926d3dc84c729441e0b428a3d266528a4a18a77940340a52ee6b7d814e9f1d1a28772571df1649ee7611bd492bb72af69722d8d536f72a30911e29d13f49267350685f2010a23887f711b2c30603a40e2bed10b72c4a5f351f9d15428cd43177f420e612341c1d1ad87373668149553f3952f662564a65ad05439a1c53aa5f30b622087f383b0e6d2c83da1c496e330e2b1c5b702ee3f1137eb957a9303ac6ef3fd54c4eb2ea503ee17bb1752648b41ef2561d90a245a6d42ae59b52589c6ef1f53f7288175102075d591187ba52aca9773e9e0296d82592ec4cff12404ce84aa5821e54e64f16c11a7e7903978f4e481731b8595884cc1b48275b63d05d787a35225e400c7e6c09d15bd5326bc4d3258ecb2e534c097a6c3b88206d285c2ca4f8337caa14b2a055853628f18655795d4af670234a8675e82678de6605528c7adf590f6e175bf3da459b7e628b345dbecb1a9e7b0006d96257c5574b3c69a8ef28983864b5fe7ef8f52a4e78120a230154a809b7ff435e87437ff85cd5b44dc04e4728af7f735d0c8d0d0f66d55a6d8061ab98185d96437f314682986629604bd57928de06465d8d49b0e309b4347c0db35a68b0409ba964d3d521762a658591246e3948c39b7bc7594f5859392db223092312eb67454df230c31c28542413232e7faf802dbfcb022a0b7e832c26587a6b3375095b766be1cc5e061e78e00d628c373da6044ae53c1f1d686330bb7361b85ea06c671ac7201fc65ba4ff60d77208f2016de024080e6d56038e6956881e6d3e2603bd6a9dfa07c0176dbfd474d0bd63e1e35195737ab60d2867ba2decd458018c3f4cf50b7009427e233cbd372733336739571a4b5d1969261ef20611c14e4c76c83cf42f7fb19a6af66c2e16693352d6034760085260741e782f63166f0a1107c0f1776d0b0d1ff03458240223d468c5595e88852faa3223fc655e694251e0ed65adb32ca5e679e1fe7b406435e1dd433aac464ade1cfe1473f1ce10170e74b6d7";

    address public immutable HELPER;
    /// keccak256(pk) => blob data contract
    mapping(bytes32 => address) public blobOf;

    event KeyRegistered(bytes32 indexed fingerprint, address indexed blob, bytes32 blobCodeHash);

    error BadHelper();
    error InvalidPublicKeyLength();
    error DegeneratePublicKey();
    error BlobDeployFailed();

    constructor(address helper) {
        if (helper.codehash != F1600_CODEHASH) revert BadHelper();
        HELPER = helper;
    }

    /// @notice Derive, validate and deploy the verifier blob for pk (or return the existing one).
    function register(bytes calldata pk) external returns (address blob) {
        bytes32 fp = keccak256(pk);
        blob = blobOf[fp];
        if (blob != address(0)) return blob;
        bytes memory code = prepare(pk);
        bytes memory init = abi.encodePacked(hex"61", uint16(BLOB_BYTES), hex"80600a5f395ff3", code);
        assembly ("memory-safe") {
            blob := create2(0, add(init, 32), mload(init), fp)
        }
        if (blob == address(0) || blob.code.length != BLOB_BYTES) revert BlobDeployFailed();
        blobOf[fp] = blob;
        emit KeyRegistered(fp, blob, blob.codehash);
    }

    /// @notice prepare(pk): the exact 20,545-byte blob. Reverts on wrong length or degenerate key.
    function prepare(bytes calldata pk) public view returns (bytes memory blob) {
        if (pk.length != PK_BYTES) revert InvalidPublicKeyLength();
        if (HELPER.codehash != F1600_CODEHASH) revert BadHelper();
        blob = new bytes(BLOB_BYTES); // blob[0] = 0x00 (EIP-3541 prefix)
        bytes memory zs = ZETAS;
        uint256[256] memory a;

        // tr = SHAKE256(pk, 64)
        bytes memory tr = shake256Batch170(pk, 64, HELPER);
        assembly ("memory-safe") {
            mcopy(add(blob, 33), add(tr, 32), 64)
        }

        // t1hat rows + degeneracy floor (centred lift of t1*2^13 larger than gamma2 for >= half)
        uint256 big;
        for (uint256 i; i < 4; ++i) {
            big += _decodeRow(pk, i, a);
            _ntt(a, zs);
            _pack(a, blob, 65 + 1024 * i);
        }
        if (big < 512) revert DegeneratePublicKey();

        // Ahat[i][j] = RejNTTPoly(rho || j || i)
        uint256[4] memory rhoLanes = _rhoLanes(pk);
        for (uint256 i; i < 4; ++i) {
            for (uint256 j; j < 4; ++j) {
                _rejNttPoly(rhoLanes, j, i, a);
                _pack(a, blob, 65 + 4096 + 1024 * (4 * i + j));
            }
        }
    }

    /// pkDecode row i into a[] as t1*2^13 (< q since 1023*2^13 = q-1); returns count of "big" lifts.
    function _decodeRow(bytes calldata pk, uint256 i, uint256[256] memory a) private pure returns (uint256 big) {
        unchecked {
            uint256 base = 32 + 320 * i;
            for (uint256 g; g < 64; ++g) {
                uint256 off = base + 5 * g;
                // 5 bytes little-endian = 4 x 10-bit coefficients
                uint256 x = uint256(uint8(pk[off])) | (uint256(uint8(pk[off + 1])) << 8)
                    | (uint256(uint8(pk[off + 2])) << 16) | (uint256(uint8(pk[off + 3])) << 24)
                    | (uint256(uint8(pk[off + 4])) << 32);
                for (uint256 k; k < 4; ++k) {
                    uint256 t = ((x >> (10 * k)) & 0x3ff) << 13;
                    a[4 * g + k] = t;
                    uint256 lift = t > Q / 2 ? Q - t : t;
                    if (lift > GAMMA2) ++big;
                }
            }
        }
    }

    /// FIPS 204 Algorithm 41, standard order, canonical outputs. Indices are bounded by the loop
    /// structure (j + len < 256), so the unchecked assembly accesses stay inside w.
    function _ntt(uint256[256] memory w, bytes memory zs) private pure {
        assembly ("memory-safe") {
            let zp := add(zs, 32)
            let m := 0
            for { let len := 128 } gt(len, 0) { len := shr(1, len) } {
                for { let start := 0 } lt(start, 256) { start := add(start, shl(1, len)) } {
                    m := add(m, 1)
                    let z := shr(232, mload(add(zp, mul(m, 3))))
                    let end := add(start, len)
                    for { let j := start } lt(j, end) { j := add(j, 1) } {
                        let pj := add(w, shl(5, j))
                        let pk := add(pj, shl(5, len))
                        let t := mulmod(z, mload(pk), Q)
                        let u := mload(pj)
                        mstore(pk, addmod(u, sub(Q, t), Q))
                        mstore(pj, addmod(u, t, Q))
                    }
                }
            }
        }
    }

    /// rho as four little-endian 64-bit Keccak lanes.
    function _rhoLanes(bytes calldata pk) private pure returns (uint256[4] memory l) {
        unchecked {
            for (uint256 k; k < 4; ++k) {
                uint256 v = 0;
                for (uint256 b; b < 8; ++b) {
                    v |= uint256(uint8(pk[8 * k + b])) << (8 * b);
                }
                l[k] = v;
            }
        }
    }

    /// FIPS 204 Algorithm 30 (RejNTTPoly) over SHAKE128(rho || j || i), rate 168 = 56 triples/block.
    function _rejNttPoly(uint256[4] memory rho, uint256 j, uint256 i, uint256[256] memory a) private view {
        uint256[25] memory st;
        st[0] = rho[0];
        st[1] = rho[1];
        st[2] = rho[2];
        st[3] = rho[3];
        st[4] = j | (i << 8) | (0x1f << 16); // bytes 32,33 then SHAKE domain/pad byte at 34
        st[20] = uint256(0x80) << 56; // final pad bit at byte 167
        uint256 n;
        while (n < 256) {
            f1600Fast170(st, HELPER);
            assembly ("memory-safe") {
                // squeeze block: byte k of the rate is byte (k & 7) of lane k >> 3 (little-endian)
                for { let k := 0 } and(lt(k, 168), lt(n, 256)) { k := add(k, 3) } {
                    let b0 := and(shr(shl(3, and(k, 7)), mload(add(st, shl(5, shr(3, k))))), 0xff)
                    let k1 := add(k, 1)
                    let b1 := and(shr(shl(3, and(k1, 7)), mload(add(st, shl(5, shr(3, k1))))), 0xff)
                    let k2 := add(k, 2)
                    let b2 := and(shr(shl(3, and(k2, 7)), mload(add(st, shl(5, shr(3, k2))))), 0x7f)
                    let v := or(b0, or(shl(8, b1), shl(16, b2)))
                    if lt(v, Q) {
                        mstore(add(a, shl(5, n)), v)
                        n := add(n, 1)
                    }
                }
            }
        }
    }

    /// compact_256(32): word w = sum_s a[8w+s] << 32s, stored big-endian at blob[off + 32w].
    function _pack(uint256[256] memory a, bytes memory blob, uint256 off) private pure {
        assembly ("memory-safe") {
            let dst := add(add(blob, 32), off)
            for { let w := 0 } lt(w, 32) { w := add(w, 1) } {
                let src := add(a, shl(8, w)) // a + 32 * 8w
                let word := 0
                for { let s := 0 } lt(s, 8) { s := add(s, 1) } {
                    word := or(word, shl(shl(5, s), mload(add(src, shl(5, s)))))
                }
                mstore(add(dst, shl(5, w)), word)
            }
        }
    }
}
