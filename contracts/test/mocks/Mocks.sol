// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {QuantumVault} from "../legacy/QuantumVault.sol";
import {QyronWithdrawalAuth as Auth} from "../legacy/QyronWithdrawalAuth.sol";

/// ERC-20 whose behaviour can be switched to every hostile/non-standard mode the vault must handle.
contract MockToken {
    enum Mode { Normal, ReturnFalse, NoReturn, FeeOnTransfer, Revert, Reenter, LyingBalance }

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    Mode public mode;
    address public reenterTarget;
    uint256 public totalSupply;

    function setMode(Mode m) external { mode = m; }
    function setReenterTarget(address t) external { reenterTarget = t; }
    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }

    function transfer(address to, uint256 a) external { _move(msg.sender, to, a); _ret(); }

    function transferFrom(address f, address to, uint256 a) external {
        allowance[f][msg.sender] -= a;
        _move(f, to, a);
        _ret();
    }

    function _move(address f, address to, uint256 a) internal {
        if (mode == Mode.Revert) revert("token: revert");
        if (mode == Mode.Reenter && reenterTarget != address(0)) {
            QuantumVault(payable(reenterTarget)).depositETH(); // must hit the reentrancy lock
        }
        if (mode == Mode.LyingBalance) return; // claims success, moves nothing
        balanceOf[f] -= a;
        uint256 fee = mode == Mode.FeeOnTransfer ? a / 100 : 0;
        balanceOf[to] += a - fee;
    }

    function _ret() internal view {
        if (mode == Mode.NoReturn) assembly { return(0, 0) }
        if (mode == Mode.ReturnFalse) assembly { mstore(0, 0) return(0, 32) }
        assembly { mstore(0, 1) return(0, 32) }
    }
}

/// Recipient that tries to re-enter the vault when paid.
contract ReentrantRecipient {
    QuantumVault public vault;
    Auth.Withdrawal public w;
    bytes public ecdsaSig;
    bytes public pqSig;
    bool public armed;

    function arm(QuantumVault v, Auth.Withdrawal calldata w_, bytes calldata e, bytes calldata p) external {
        vault = v;
        w = w_;
        ecdsaSig = e;
        pqSig = p;
        armed = true;
    }

    receive() external payable {
        if (armed) vault.withdraw(w, ecdsaSig, pqSig); // reverts -> outer transfer fails
    }
}

/// Forces ETH into a contract that refuses plain transfers (SELFDESTRUCT in the creation tx, EIP-6780).
contract ForceSend {
    constructor(address payable target) payable {
        selfdestruct(target);
    }
}
