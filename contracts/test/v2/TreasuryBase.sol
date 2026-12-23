// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {VerifierBase} from "../VerifierBase.sol";
import {MockToken} from "../mocks/Mocks.sol";
import {KeyRegistry} from "../../src/KeyRegistry.sol";
import {IMLDSAVerifier} from "../../src/vendor/fireblocks-mldsa/IMLDSAVerifier.sol";
import {VeythTreasury as Treasury} from "../../src/VeythTreasury.sol";
import {VeythTreasuryFactory as TFactory} from "../../src/VeythTreasuryFactory.sol";
import {VeythAuth as Auth} from "../../src/VeythAuth.sol";

/// Deterministic Treasury+ world matching packages/crypto/scripts/gen-treasury-fixtures.ts.
/// Real Keccak helper, real ML-DSA-44 verifier, real registry, genuine signatures. Nothing mocked except the token.
abstract contract TreasuryBase is VerifierBase {
    address internal constant TFACTORY = 0xFAc7000000000000000000000000000000000003;
    address internal constant TOKEN = 0x70cE000000000000000000000000000000000002;
    address internal constant R1 = address(0xBEEF);
    address internal constant R2 = address(0xCAFE);
    address internal constant ATTACKER = 0xA77AC00000000000000000000000000000000003;
    uint256 internal constant ALICE_KEY = 0xa11ce;
    uint256 internal constant AGENT_KEY = 0xa9e47;
    uint256 internal constant GUARDIAN_KEY = 0x9a4d1a;
    uint256 internal constant ETH_CAP = 10 ether;
    uint256 internal constant MAX_TOKEN_CAP = 1_000_000 ether;

    string internal fx;
    address internal alice;
    address internal agent;
    address internal guardian;
    KeyRegistry internal registry;
    TFactory internal tf;
    MockToken internal token;
    Treasury internal t0; // alice, key A, index 0
    Treasury internal t1; // alice, key A, index 1
    bytes internal pkA;
    uint256 internal NOW;
    uint256 internal EXPIRY;
    uint256 internal DEADLINE;
    uint256 internal createGas;

    function setUp() public virtual override {
        super.setUp();
        fx = vm.readFile("test/fixtures/treasury.json");
        alice = vm.addr(ALICE_KEY);
        agent = vm.addr(AGENT_KEY);
        guardian = vm.addr(GUARDIAN_KEY);
        assertEq(alice, vm.parseJsonAddress(fx, ".addresses.ALICE"));
        assertEq(agent, vm.parseJsonAddress(fx, ".addresses.AGENT"));
        assertEq(guardian, vm.parseJsonAddress(fx, ".addresses.GUARDIAN"));
        NOW = vm.parseUint(vm.parseJsonString(fx, ".times.NOW"));
        EXPIRY = vm.parseUint(vm.parseJsonString(fx, ".times.EXPIRY"));
        DEADLINE = vm.parseUint(vm.parseJsonString(fx, ".times.DEADLINE"));
        pkA = vm.parseJsonBytes(fx, ".pkA");
        vm.warp(NOW);

        registry = new KeyRegistry(helper);
        deployCodeTo("Mocks.sol:MockToken", TOKEN);
        token = MockToken(TOKEN);
        deployCodeTo(
            "VeythTreasuryFactory.sol:VeythTreasuryFactory",
            abi.encode(IMLDSAVerifier(address(verifier)), registry, ETH_CAP, MAX_TOKEN_CAP),
            TFACTORY
        );
        tf = TFactory(TFACTORY);
        vm.setNonce(TFACTORY, 1000);
        vm.startPrank(alice);
        t0 = tf.createTreasury(pkA, vm.parseJsonBytes(fx, ".popT0"));
        bytes memory popT1 = vm.parseJsonBytes(fx, ".popT1");
        uint256 g = gasleft();
        t1 = tf.createTreasury(pkA, popT1); // key blob already registered by t0
        createGas = g - gasleft();
        vm.stopPrank();
        assertEq(address(t0), vm.parseJsonAddress(fx, ".addresses.T0"));
        assertEq(address(t1), vm.parseJsonAddress(fx, ".addresses.T1"));

        vm.deal(alice, 100 ether);
        token.mint(alice, 10_000 ether);
        vm.prank(alice);
        token.approve(address(t0), type(uint256).max);
    }

    // ------------------------------------------------------------ fixture readers

    function _s(string memory key, string memory field) internal view returns (string memory) {
        return string.concat(key, ".", field);
    }

    function _u(string memory key, string memory field) internal view returns (uint256) {
        return vm.parseUint(vm.parseJsonString(fx, _s(key, field)));
    }

    function _pq(string memory key) internal view returns (bytes memory) {
        return vm.parseJsonBytes(fx, _s(key, "sig"));
    }

    function _wd(string memory key) internal view returns (Auth.Withdraw memory w) {
        w = Auth.Withdraw({
            asset: vm.parseJsonAddress(fx, _s(key, "asset")),
            recipient: vm.parseJsonAddress(fx, _s(key, "recipient")),
            amount: _u(key, "amount"),
            nonce: _u(key, "nonce"),
            deadline: _u(key, "deadline")
        });
    }

    function _sa(string memory key) internal view returns (Auth.SetAllowance memory a) {
        a.allowanceId = _u(key, "allowanceId");
        a.agent = vm.parseJsonAddress(fx, _s(key, "agent"));
        a.asset = vm.parseJsonAddress(fx, _s(key, "asset"));
        a.maxPerTx = _u(key, "maxPerTx");
        a.periodCap = _u(key, "periodCap");
        a.periodSeconds = _u(key, "periodSeconds");
        a.totalCap = _u(key, "totalCap");
        a.expiry = _u(key, "expiry");
        a.recipients = vm.parseJsonAddressArray(fx, _s(key, "recipients"));
        a.nonce = _u(key, "nonce");
        a.deadline = _u(key, "deadline");
    }

    function _sg(string memory key) internal view returns (Auth.SetGuardian memory g) {
        g = Auth.SetGuardian(vm.parseJsonAddress(fx, _s(key, "guardian")), _u(key, "nonce"), _u(key, "deadline"));
    }

    function _aa(string memory key) internal view returns (Auth.AddAsset memory t) {
        t = Auth.AddAsset(vm.parseJsonAddress(fx, _s(key, "token")), _u(key, "cap"), _u(key, "nonce"), _u(key, "deadline"));
    }

    function _uf(string memory key) internal view returns (Auth.Unfreeze memory u) {
        u = Auth.Unfreeze(_u(key, "freezeEpoch"), _u(key, "nonce"), _u(key, "deadline"));
    }

    // ------------------------------------------------------------ signing + actions

    function _ecdsa(uint256 key, Treasury t, bytes32 structHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, t.authDigest(structHash));
        return abi.encodePacked(r, s, v);
    }

    /// Bootstraps T0 with the fixture's nonce 0..3 sequence: token, ETH allowance 0, token allowance 1, guardian.
    function _bootstrap() internal {
        Auth.AddAsset memory aa = _aa(".addToken");
        t0.addAsset(aa, _ecdsa(ALICE_KEY, t0, Auth.hash(aa)), _pq(".addToken"));
        Auth.SetAllowance memory a0 = _sa(".allowEth");
        t0.setAllowance(a0, _ecdsa(ALICE_KEY, t0, Auth.hash(a0)), _pq(".allowEth"));
        Auth.SetAllowance memory a1 = _sa(".allowTok");
        t0.setAllowance(a1, _ecdsa(ALICE_KEY, t0, Auth.hash(a1)), _pq(".allowTok"));
        Auth.SetGuardian memory g = _sg(".setGuardian");
        t0.setGuardian(g, _ecdsa(ALICE_KEY, t0, Auth.hash(g)), _pq(".setGuardian"));
        assertEq(t0.nonce(), 4);
    }

    function _fund(uint256 eth, uint256 tok) internal {
        vm.startPrank(alice);
        if (eth > 0) t0.depositETH{value: eth}();
        if (tok > 0) t0.depositToken(TOKEN, tok);
        vm.stopPrank();
    }

    function _spend(uint256 id, address to, uint256 amount) internal {
        vm.prank(agent);
        t0.agentSpend(id, to, amount);
    }
}
