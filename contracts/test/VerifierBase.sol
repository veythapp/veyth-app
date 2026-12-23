// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {MLDSA44Verifier} from "../src/vendor/fireblocks-mldsa/MLDSA44Verifier.sol";

/// Deploys the real Keccak-f[1600] helper, the real verifier and prepared key blobs. Nothing mocked.
abstract contract VerifierBase is Test {
    MLDSA44Verifier internal verifier;
    address internal helper;
    uint256 internal helperDeployGas;
    uint256 internal verifierDeployGas;

    function setUp() public virtual {
        string memory hexStr = vm.readFile("helpers/f1600_170.hex");
        bytes memory runtime = vm.parseBytes(string.concat("0x", _trim(hexStr)));
        uint256 g = gasleft();
        helper = deployRaw(runtime);
        helperDeployGas = g - gasleft();
        g = gasleft();
        verifier = new MLDSA44Verifier(helper);
        verifierDeployGas = g - gasleft();
    }

    /// CREATE with a 10-byte stub that returns `runtime` verbatim: PUSH2 len DUP1 PUSH1 0x0a PUSH0 CODECOPY PUSH0 RETURN
    function deployRaw(bytes memory runtime) internal returns (address a) {
        require(runtime.length <= 0xffff, "too large");
        bytes memory init = bytes.concat(
            hex"61", bytes2(uint16(runtime.length)), hex"80600a5f395ff3", runtime
        );
        assembly {
            a := create(0, add(init, 32), mload(init))
        }
        require(a != address(0) && a.code.length == runtime.length, "raw deploy failed");
    }

    function _trim(string memory s) private pure returns (string memory) {
        bytes memory b = bytes(s);
        uint256 n = b.length;
        while (n > 0 && (b[n - 1] == 0x0a || b[n - 1] == 0x0d || b[n - 1] == 0x20)) n--;
        bytes memory o = new bytes(n);
        for (uint256 i; i < n; ++i) o[i] = b[i];
        return string(o);
    }
}
