// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {TreasuryBase} from "./TreasuryBase.sol";
import {VeythTreasury as Treasury} from "../../src/VeythTreasury.sol";
import {VeythAuth as Auth} from "../../src/VeythAuth.sol";

/// Local execution gas of each Treasury+ operation (anvil/forge, excludes calldata and L1 components). Run with -vv.
contract TreasuryGasTest is TreasuryBase {
    function test_gas_operations() public {
        console.log("createTreasury (blob registered)", createGas);
        uint256 g;
        Auth.AddAsset memory aa = _aa(".addToken");
        bytes memory e = _ecdsa(ALICE_KEY, t0, Auth.hash(aa));
        bytes memory pq = _pq(".addToken");
        g = gasleft();
        t0.addAsset(aa, e, pq);
        console.log("addAsset (dual)       ", g - gasleft());
        Auth.SetAllowance memory a0 = _sa(".allowEth");
        e = _ecdsa(ALICE_KEY, t0, Auth.hash(a0));
        pq = _pq(".allowEth");
        g = gasleft();
        t0.setAllowance(a0, e, pq);
        console.log("setAllowance (dual)   ", g - gasleft());
        Auth.SetAllowance memory a1 = _sa(".allowTok");
        t0.setAllowance(a1, _ecdsa(ALICE_KEY, t0, Auth.hash(a1)), _pq(".allowTok"));
        Auth.SetGuardian memory sg = _sg(".setGuardian");
        e = _ecdsa(ALICE_KEY, t0, Auth.hash(sg));
        pq = _pq(".setGuardian");
        g = gasleft();
        t0.setGuardian(sg, e, pq);
        console.log("setGuardian (dual)    ", g - gasleft());
        _fund(5 ether, 1_000 ether);
        vm.prank(agent);
        g = gasleft();
        t0.agentSpend(0, R1, 1 ether);
        console.log("agentSpend ETH        ", g - gasleft());
        vm.prank(agent);
        g = gasleft();
        t0.agentSpend(1, R1, 10 ether);
        console.log("agentSpend token      ", g - gasleft());
        Auth.Withdraw memory w = _wd(".wdEth4");
        e = _ecdsa(ALICE_KEY, t0, Auth.hash(w));
        pq = _pq(".wdEth4");
        g = gasleft();
        t0.withdraw(w, e, pq);
        console.log("withdraw ETH (dual)   ", g - gasleft());
        vm.prank(guardian);
        g = gasleft();
        t0.freeze();
        console.log("freeze (guardian)     ", g - gasleft());
        vm.prank(alice);
        g = gasleft();
        t0.revokeAllowance(0);
        console.log("revokeAllowance       ", g - gasleft());
    }
}
