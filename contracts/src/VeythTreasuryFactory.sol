// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VeythTreasury, IKeyRegistry} from "./VeythTreasury.sol";
import {VeythAuth as Auth} from "./VeythAuth.sol";
import {KeyRegistry} from "./KeyRegistry.sol";
import {IMLDSAVerifier} from "./vendor/fireblocks-mldsa/IMLDSAVerifier.sol";

/// @title VeythTreasuryFactory — V2 Treasury+ creation (EXPERIMENTAL, UNAUDITED)
/// @notice Reuses the stateless MLDSA44Verifier and the permissionless KeyRegistry by injection, exactly like
///         QuantumVaultPublicFactory. Chain restriction enforced in the contract (2.7A.2):
///         - local Anvil (31337): any dependencies and caps (tests);
///         - Robinhood Chain (4663): ONLY the Phase 7 verifier and registry, pinned by address AND code hash (QF-28),
///           ETH only (maxTokenCap must be 0, so addAsset can never succeed) and a per-treasury ETH balance cap of at
///           most MAINNET_MAX_ETH_CAP. Raising either needs a new, reviewed factory version.
///         Every other chain is refused. Deploying on 4663 additionally needs explicit operator approval
///         (script/DeployTreasuryPlus.s.sol). No owner, setters, upgrade or fee.
contract VeythTreasuryFactory {
    bytes32 internal constant F1600_CODEHASH = 0x4afb4435879cdf8e50474c7aab2bc3a679caed432550ad6dba64f509309a817b;
    uint256 internal constant LOCAL_CHAIN_ID = 31337;
    uint256 internal constant ROBINHOOD_CHAIN_ID = 4663;
    /// Hard ceiling for the per-treasury ETH balance cap on Robinhood Chain (same as the Phase 9 public vault).
    uint256 public constant MAINNET_MAX_ETH_CAP = 0.001 ether;
    // Exact-match-verified Phase 7 deployments on 4663 (deployments/4663.json).
    address internal constant MAINNET_VERIFIER = 0x24D4bCd682dc47b081Cfe49281B7E6E6b5A53FD7;
    bytes32 internal constant MAINNET_VERIFIER_CODEHASH = 0xef0f1e3bc1bc2007290bace64f125dc9e0501c460bfc461ff27dfd84f24b204e;
    address internal constant MAINNET_REGISTRY = 0x6985bF95a702CDc20e4D0C56cafA55d6B907D557;
    bytes32 internal constant MAINNET_REGISTRY_CODEHASH = 0x187edbf49548ee4967484a6c2cf44642f3b2d9b1d0a761c0cb34f5d2f02eab50;

    IMLDSAVerifier public immutable verifier;
    KeyRegistry public immutable registry;
    uint256 public immutable ethCap;
    uint256 public immutable maxTokenCap;

    mapping(address => bool) public isTreasury;
    mapping(address => address[]) private _treasuriesOf;

    event TreasuryCreated(
        address indexed owner, address indexed treasury, bytes32 indexed pkFingerprint, address pkBlob, uint256 index
    );

    error UnsupportedChain();
    error InvalidDependency();
    error InvalidProofOfPossession();
    error NotTreasury();
    error MainnetLimitExceeded();

    constructor(IMLDSAVerifier verifier_, KeyRegistry registry_, uint256 ethCap_, uint256 maxTokenCap_) {
        if (block.chainid == ROBINHOOD_CHAIN_ID) {
            if (
                address(verifier_) != MAINNET_VERIFIER || address(verifier_).codehash != MAINNET_VERIFIER_CODEHASH
                    || address(registry_) != MAINNET_REGISTRY || address(registry_).codehash != MAINNET_REGISTRY_CODEHASH
            ) revert InvalidDependency();
            if (ethCap_ > MAINNET_MAX_ETH_CAP || maxTokenCap_ != 0) revert MainnetLimitExceeded();
        } else if (block.chainid != LOCAL_CHAIN_ID) {
            revert UnsupportedChain();
        }
        if (ethCap_ == 0 || address(verifier_).code.length == 0 || address(registry_).code.length == 0) {
            revert InvalidDependency();
        }
        if (registry_.HELPER().codehash != F1600_CODEHASH) revert InvalidDependency();
        verifier = verifier_;
        registry = registry_;
        ethCap = ethCap_;
        maxTokenCap = maxTokenCap_;
    }

    /// @param popSig ML-DSA-44 signature over registrationMessage(msg.sender, keccak256(pk), index)
    function createTreasury(bytes calldata pk, bytes calldata popSig) public virtual returns (VeythTreasury t) {
        address blob = registry.register(pk);
        bytes32 fp = keccak256(pk);
        uint256 index = _treasuriesOf[msg.sender].length;
        if (!_verify(blob, registrationMessage(msg.sender, fp, index), popSig)) revert InvalidProofOfPossession();
        t = new VeythTreasury(msg.sender, verifier, IKeyRegistry(address(registry)), blob, fp, ethCap, maxTokenCap);
        isTreasury[address(t)] = true;
        _treasuriesOf[msg.sender].push(address(t));
        emit TreasuryCreated(msg.sender, address(t), fp, blob, index);
    }

    /// Called by a treasury when a recovery finishes, so the new owner finds it in treasuriesOf. Ownership itself
    /// lives in the treasury: always read owner() there. The list only grows, which keeps creation indexes unique.
    function recordOwner(address newOwner) external {
        if (!isTreasury[msg.sender]) revert NotTreasury();
        _treasuriesOf[newOwner].push(msg.sender);
    }

    function registrationMessage(address owner, bytes32 pkFingerprint, uint256 index) public view returns (bytes memory) {
        return Auth.registrationMessage(block.chainid, address(this), owner, pkFingerprint, index);
    }

    function treasuriesOf(address owner) external view returns (address[] memory) {
        return _treasuriesOf[owner];
    }

    function _verify(address blob, bytes memory message, bytes calldata sig) private view returns (bool) {
        try verifier.verify(blob, message, sig) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }
}
