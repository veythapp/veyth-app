// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title QyronWithdrawalAuth — canonical QYRON withdrawal authorization v1
/// @notice Normative spec: docs/WITHDRAWAL_AUTHORIZATION_SPEC.md. TypeScript mirror:
///         packages/crypto/src/authorization.ts; cross-checked by contracts/test/WithdrawalAuth.t.sol.
///         - PQ half: ML-DSA-44 signs pqMessage() — ten static ABI words (320 bytes), no packing.
///         - Classical half: ECDSA signs the EIP-712 digest() of the same fields.
///         Callers MUST pass block.chainid and address(this) for chainId / vault.
library QyronWithdrawalAuth {
    bytes32 internal constant PQ_AUTH_DOMAIN_TAG = "QYRON.QuantumVault.PQAuth";
    uint256 internal constant AUTH_VERSION = 1;
    uint8 internal constant OP_WITHDRAW = 1;
    uint8 internal constant OP_REGISTER_KEY = 2;

    bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant WITHDRAWAL_TYPEHASH = keccak256(
        "Withdrawal(uint8 operation,address asset,address recipient,uint256 amount,uint256 nonce,uint256 deadline)"
    );
    bytes32 internal constant NAME_HASH = keccak256("QYRON Quantum Vault");
    bytes32 internal constant VERSION_HASH = keccak256("1");

    struct Withdrawal {
        address asset; // address(0) = native ETH
        address recipient;
        uint256 amount;
        uint256 nonce;
        uint256 deadline; // valid while block.timestamp <= deadline
    }

    function pqMessage(Withdrawal memory w, uint256 chainId, address vault) internal pure returns (bytes memory) {
        return abi.encode(
            PQ_AUTH_DOMAIN_TAG,
            AUTH_VERSION,
            uint256(OP_WITHDRAW),
            chainId,
            vault,
            w.asset,
            w.recipient,
            w.amount,
            w.nonce,
            w.deadline
        );
    }

    /// Proof-of-possession message signed once at vault creation (8 words, 256 bytes). Binds the key
    /// to chain, factory, owner and the owner's vault index, so it cannot be replayed for another vault.
    /// Operation 2 and a different length keep it disjoint from withdrawal messages.
    function registrationMessage(uint256 chainId, address factory, address owner, bytes32 pkFingerprint, uint256 vaultIndex)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encode(
            PQ_AUTH_DOMAIN_TAG, AUTH_VERSION, uint256(OP_REGISTER_KEY), chainId, factory, owner, pkFingerprint, vaultIndex
        );
    }

    function domainSeparator(uint256 chainId, address vault) internal pure returns (bytes32) {
        return keccak256(abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, chainId, vault));
    }

    function structHash(Withdrawal memory w) internal pure returns (bytes32) {
        return keccak256(abi.encode(WITHDRAWAL_TYPEHASH, OP_WITHDRAW, w.asset, w.recipient, w.amount, w.nonce, w.deadline));
    }

    function digest(Withdrawal memory w, uint256 chainId, address vault) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1901", domainSeparator(chainId, vault), structHash(w)));
    }
}
