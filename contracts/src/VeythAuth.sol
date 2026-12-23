// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title VeythAuth — VEYTH owner authorization v2
/// @notice Every owner operation that moves value or expands authority needs BOTH:
///         - ECDSA (owner EOA) over the EIP-712 digest: domain {name "VEYTH Treasury", version "2",
///           chainId, verifyingContract = treasury}, struct = the operation below;
///         - ML-DSA-44 over pqMessage(): six static ABI words (192 bytes):
///           tag "VEYTH.Treasury.PQAuth", version 2, operation, chainId, treasury, EIP-712 structHash.
///         The struct hash carries the operation code, every parameter, the owner nonce and the deadline.
///         Disjointness:
///         - v1 uses a different PQ tag and 320/256-byte messages, and a different EIP-712 name and version.
///         - The v2 registration message is 256 bytes with operation OP_REGISTER_KEY.
///         TypeScript mirror: packages/crypto/src/treasuryAuth.ts. Parity: contracts/test/v2/TreasuryAuth.t.sol.
library VeythAuth {
    bytes32 internal constant PQ_TAG = "VEYTH.Treasury.PQAuth";
    uint256 internal constant AUTH_VERSION = 2;

    uint8 internal constant OP_WITHDRAW = 1;
    uint8 internal constant OP_SET_ALLOWANCE = 2;
    uint8 internal constant OP_SET_GUARDIAN = 3;
    uint8 internal constant OP_ADD_ASSET = 4;
    uint8 internal constant OP_UNFREEZE = 5;
    uint8 internal constant OP_SET_RECOVERY = 6;
    uint8 internal constant OP_ROTATE_KEY = 7;
    uint8 internal constant OP_START_RECOVERY = 8; // ML-DSA half only; the classical half is the transaction sender
    uint8 internal constant OP_REGISTER_KEY = 16;

    bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant NAME_HASH = keccak256("VEYTH Treasury");
    bytes32 internal constant VERSION_HASH = keccak256("2");

    bytes32 internal constant WITHDRAW_TYPEHASH = keccak256(
        "Withdraw(uint8 operation,address asset,address recipient,uint256 amount,uint256 nonce,uint256 deadline)"
    );
    bytes32 internal constant SET_ALLOWANCE_TYPEHASH = keccak256(
        "SetAllowance(uint8 operation,uint256 allowanceId,address agent,address asset,uint256 maxPerTx,uint256 periodCap,uint256 periodSeconds,uint256 totalCap,uint256 expiry,address[] recipients,uint256 nonce,uint256 deadline)"
    );
    bytes32 internal constant SET_GUARDIAN_TYPEHASH =
        keccak256("SetGuardian(uint8 operation,address guardian,uint256 nonce,uint256 deadline)");
    bytes32 internal constant ADD_ASSET_TYPEHASH =
        keccak256("AddAsset(uint8 operation,address token,uint256 cap,uint256 nonce,uint256 deadline)");
    bytes32 internal constant UNFREEZE_TYPEHASH =
        keccak256("Unfreeze(uint8 operation,uint256 freezeEpoch,uint256 nonce,uint256 deadline)");

    bytes32 internal constant SET_RECOVERY_TYPEHASH = keccak256(
        "SetRecovery(uint8 operation,address recovery,bytes32 keyFingerprint,uint256 delay,uint256 nonce,uint256 deadline)"
    );
    bytes32 internal constant ROTATE_KEY_TYPEHASH =
        keccak256("RotateKey(uint8 operation,bytes32 newKeyFingerprint,uint256 nonce,uint256 deadline)");
    bytes32 internal constant START_RECOVERY_TYPEHASH = keccak256(
        "StartRecovery(uint8 operation,address newOwner,bytes32 newKeyFingerprint,uint256 recoveryEpoch,uint256 deadline)"
    );

    struct Withdraw {
        address asset; // address(0) = native ETH
        address recipient;
        uint256 amount;
        uint256 nonce;
        uint256 deadline;
    }

    /// Creates (allowanceId == next id) or modifies (existing, unrevoked id) an agent allowance.
    struct SetAllowance {
        uint256 allowanceId;
        address agent;
        address asset;
        uint256 maxPerTx;
        uint256 periodCap;
        uint256 periodSeconds;
        uint256 totalCap; // lifetime budget; never reset by period rollover or modification
        uint256 expiry; // agent spends valid while block.timestamp <= expiry
        address[] recipients; // 1..8, strictly increasing (sorted, unique)
        uint256 nonce;
        uint256 deadline;
    }

    struct SetGuardian {
        address guardian; // address(0) removes the guardian
        uint256 nonce;
        uint256 deadline;
    }

    struct AddAsset {
        address token;
        uint256 cap;
        uint256 nonce;
        uint256 deadline;
    }

    struct Unfreeze {
        uint256 freezeEpoch; // must equal the treasury's current epoch: pre-signed unfreezes die on the next freeze
        uint256 nonce;
        uint256 deadline;
    }

    /// Names the wallet AND the ML-DSA key that may take over after `delay`. Any SetRecovery cancels a running recovery.
    struct SetRecovery {
        address recovery; // address(0) removes it; then keyFingerprint and delay must be zero too
        bytes32 keyFingerprint;
        uint256 delay;
        uint256 nonce;
        uint256 deadline;
    }

    struct RotateKey {
        bytes32 newKeyFingerprint;
        uint256 nonce;
        uint256 deadline;
    }

    struct StartRecovery {
        address newOwner;
        bytes32 newKeyFingerprint;
        uint256 recoveryEpoch; // the treasury's current epoch: a start signed for an earlier setting is dead
        uint256 deadline;
    }

    function hash(Withdraw memory w) internal pure returns (bytes32) {
        return keccak256(abi.encode(WITHDRAW_TYPEHASH, OP_WITHDRAW, w.asset, w.recipient, w.amount, w.nonce, w.deadline));
    }

    function hash(SetAllowance memory a) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                abi.encode(SET_ALLOWANCE_TYPEHASH, OP_SET_ALLOWANCE, a.allowanceId, a.agent, a.asset, a.maxPerTx),
                abi.encode(
                    a.periodCap,
                    a.periodSeconds,
                    a.totalCap,
                    a.expiry,
                    keccak256(abi.encodePacked(a.recipients)), // EIP-712 address[]: 32-byte padded elements
                    a.nonce,
                    a.deadline
                )
            )
        );
    }

    function hash(SetGuardian memory g) internal pure returns (bytes32) {
        return keccak256(abi.encode(SET_GUARDIAN_TYPEHASH, OP_SET_GUARDIAN, g.guardian, g.nonce, g.deadline));
    }

    function hash(AddAsset memory t) internal pure returns (bytes32) {
        return keccak256(abi.encode(ADD_ASSET_TYPEHASH, OP_ADD_ASSET, t.token, t.cap, t.nonce, t.deadline));
    }

    function hash(Unfreeze memory u) internal pure returns (bytes32) {
        return keccak256(abi.encode(UNFREEZE_TYPEHASH, OP_UNFREEZE, u.freezeEpoch, u.nonce, u.deadline));
    }

    function hash(SetRecovery memory r) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(SET_RECOVERY_TYPEHASH, OP_SET_RECOVERY, r.recovery, r.keyFingerprint, r.delay, r.nonce, r.deadline)
        );
    }

    function hash(RotateKey memory k) internal pure returns (bytes32) {
        return keccak256(abi.encode(ROTATE_KEY_TYPEHASH, OP_ROTATE_KEY, k.newKeyFingerprint, k.nonce, k.deadline));
    }

    function hash(StartRecovery memory r) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                START_RECOVERY_TYPEHASH, OP_START_RECOVERY, r.newOwner, r.newKeyFingerprint, r.recoveryEpoch, r.deadline
            )
        );
    }

    function domainSeparator(uint256 chainId, address treasury) internal pure returns (bytes32) {
        return keccak256(abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, chainId, treasury));
    }

    function digest(bytes32 structHash, uint256 chainId, address treasury) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1901", domainSeparator(chainId, treasury), structHash));
    }

    function pqMessage(uint8 op, bytes32 structHash, uint256 chainId, address treasury) internal pure returns (bytes memory) {
        return abi.encode(PQ_TAG, AUTH_VERSION, uint256(op), chainId, treasury, structHash);
    }

    /// Proof of possession at treasury creation (8 words, 256 bytes); binds chain, factory, owner, key, index.
    function registrationMessage(uint256 chainId, address factory, address owner, bytes32 pkFingerprint, uint256 index)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encode(PQ_TAG, AUTH_VERSION, uint256(OP_REGISTER_KEY), chainId, factory, owner, pkFingerprint, index);
    }
}
