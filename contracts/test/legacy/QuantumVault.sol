// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {QyronWithdrawalAuth as Auth} from "./QyronWithdrawalAuth.sol";
import {IMLDSAVerifier} from "../../src/vendor/fireblocks-mldsa/IMLDSAVerifier.sol";

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
}

/// @title QuantumVault — single-owner vault with hybrid ECDSA + ML-DSA-44 withdrawal authorization
/// @notice Created only by QuantumVaultFactory. Every configuration value is immutable: there is no
///         admin, no upgrade, no ownership transfer, no key rotation and no recovery path. A withdrawal
///         needs (1) an EIP-712 ECDSA signature by `owner` and (2) an ML-DSA-44 signature verified
///         on-chain under the registered key, both over the same intent (docs/WITHDRAWAL_AUTHORIZATION_SPEC.md).
///         Experimental alpha restriction: only `owner` may deposit, and balances are capped. The caps
///         never gate withdrawals.
contract QuantumVault {
    uint256 private constant SECP256K1_N_HALF = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    address public immutable owner;
    IMLDSAVerifier public immutable verifier;
    address public immutable pkBlob;
    bytes32 public immutable pkBlobCodeHash;
    bytes32 public immutable pkFingerprint; // keccak256 of the 1,312-byte ML-DSA-44 public key
    address public immutable factory;
    uint256 public immutable ethCap;
    address public immutable token; // the single supported ERC-20, or address(0) for none
    uint256 public immutable tokenCap;

    /// Next valid withdrawal nonce. Increases by exactly one per successful withdrawal.
    uint256 public nonce;
    uint256 private _locked = 1;

    event Deposited(address indexed asset, address indexed from, uint256 amount);
    event Withdrawn(address indexed asset, address indexed recipient, uint256 amount, uint256 indexed nonce);

    error NotOwner();
    error ZeroAmount();
    error CapExceeded();
    error UnsupportedAsset();
    error UnsupportedTokenBehavior();
    error DirectTransferRejected();
    error Reentrancy();
    error Expired();
    error BadNonce();
    error BadRecipient();
    error InsufficientBalance();
    error InvalidClassicalSignature();
    error KeyDataMismatch();
    error InvalidPostQuantumSignature();
    error TransferFailed();

    constructor(
        address owner_,
        IMLDSAVerifier verifier_,
        address pkBlob_,
        bytes32 pkFingerprint_,
        uint256 ethCap_,
        address token_,
        uint256 tokenCap_
    ) {
        owner = owner_;
        verifier = verifier_;
        pkBlob = pkBlob_;
        pkBlobCodeHash = pkBlob_.codehash;
        pkFingerprint = pkFingerprint_;
        factory = msg.sender;
        ethCap = ethCap_;
        token = token_;
        tokenCap = tokenCap_;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    /// Plain transfers are refused so deposits always pass the owner/cap checks. ETH can still be
    /// forced in (SELFDESTRUCT, coinbase); it simply becomes withdrawable by the owner.
    receive() external payable {
        revert DirectTransferRejected();
    }

    function depositETH() external payable nonReentrant {
        if (msg.sender != owner) revert NotOwner();
        if (msg.value == 0) revert ZeroAmount();
        if (address(this).balance > ethCap) revert CapExceeded();
        emit Deposited(address(0), msg.sender, msg.value);
    }

    /// Pulls exactly `amount` of the supported token. Fee-on-transfer or otherwise non-exact
    /// tokens revert rather than being mis-accounted.
    function depositToken(uint256 amount) external nonReentrant {
        if (msg.sender != owner) revert NotOwner();
        if (token == address(0)) revert UnsupportedAsset();
        if (amount == 0) revert ZeroAmount();
        uint256 before = _balanceOf(token, address(this));
        _call(token, abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), amount)); // transferFrom
        uint256 afterBal = _balanceOf(token, address(this));
        if (afterBal < before || afterBal - before != amount) revert UnsupportedTokenBehavior();
        if (afterBal > tokenCap) revert CapExceeded();
        emit Deposited(token, msg.sender, amount);
    }

    /// @notice Hybrid-authorized withdrawal. Callable by anyone (e.g. a relayer): authority comes only
    ///         from the two signatures. Any failure reverts the whole call, leaving nonce and balances intact.
    function withdraw(Auth.Withdrawal calldata w, bytes calldata ecdsaSig, bytes calldata pqSig) external nonReentrant {
        if (block.timestamp > w.deadline) revert Expired();
        if (w.nonce != nonce) revert BadNonce();
        if (w.amount == 0) revert ZeroAmount();
        if (w.recipient == address(0) || w.recipient == address(this)) revert BadRecipient();
        if (w.asset != address(0) && (w.asset != token || token == address(0))) revert UnsupportedAsset();
        if (balanceOf(w.asset) < w.amount) revert InsufficientBalance();

        Auth.Withdrawal memory m = w;
        if (_recover(Auth.digest(m, block.chainid, address(this)), ecdsaSig) != owner) revert InvalidClassicalSignature();
        if (pkBlob.codehash != pkBlobCodeHash) revert KeyDataMismatch();
        if (!_pqValid(Auth.pqMessage(m, block.chainid, address(this)), pqSig)) revert InvalidPostQuantumSignature();

        nonce = w.nonce + 1; // effects before interactions

        if (w.asset == address(0)) {
            (bool ok,) = w.recipient.call{value: w.amount}("");
            if (!ok) revert TransferFailed();
        } else {
            uint256 vaultBefore = _balanceOf(w.asset, address(this));
            uint256 recipientBefore = _balanceOf(w.asset, w.recipient);
            _call(w.asset, abi.encodeWithSelector(0xa9059cbb, w.recipient, w.amount)); // transfer
            if (
                _balanceOf(w.asset, address(this)) != vaultBefore - w.amount
                    || _balanceOf(w.asset, w.recipient) != recipientBefore + w.amount
            ) revert UnsupportedTokenBehavior();
        }
        emit Withdrawn(w.asset, w.recipient, w.amount, w.nonce);
    }

    /// Withdrawable balance of `asset` (address(0) = ETH). Everything held belongs to the owner.
    function balanceOf(address asset) public view returns (uint256) {
        if (asset == address(0)) return address(this).balance;
        if (asset != token || token == address(0)) return 0;
        return _balanceOf(asset, address(this));
    }

    /// EIP-712 digest the owner's wallet must sign for `w` on this vault and chain.
    function withdrawalDigest(Auth.Withdrawal calldata w) external view returns (bytes32) {
        return Auth.digest(w, block.chainid, address(this));
    }

    /// Exact 320-byte message the ML-DSA-44 key must sign for `w` on this vault and chain.
    function withdrawalPqMessage(Auth.Withdrawal calldata w) external view returns (bytes memory) {
        return Auth.pqMessage(w, block.chainid, address(this));
    }

    function _pqValid(bytes memory message, bytes calldata sig) private view returns (bool) {
        try verifier.verify(pkBlob, message, sig) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }

    /// ECDSA recover with EIP-2 low-s and v ∈ {27, 28}; returns address(0) on any malformed input.
    function _recover(bytes32 digest, bytes calldata sig) private pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (uint256(s) > SECP256K1_N_HALF || (v != 27 && v != 28)) return address(0);
        return ecrecover(digest, v, r, s);
    }

    function _balanceOf(address t, address who) private view returns (uint256) {
        return IERC20Like(t).balanceOf(who);
    }

    /// Token call accepting both "returns true" and "returns nothing" ERC-20s; false or revert fails.
    function _call(address t, bytes memory data) private {
        if (t.code.length == 0) revert UnsupportedTokenBehavior();
        (bool ok, bytes memory ret) = t.call(data);
        if (!ok || (ret.length != 0 && (ret.length != 32 || abi.decode(ret, (uint256)) != 1))) {
            revert UnsupportedTokenBehavior();
        }
    }
}
