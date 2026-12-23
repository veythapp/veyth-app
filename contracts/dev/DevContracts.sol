// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// Local development only (chain 31337). Anyone can mint. Never deploy these to a public network.
contract TestToken {
    string public constant name = "Test Dollar";
    string public constant symbol = "tUSD";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; emit Transfer(address(0), to, a); }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; emit Approval(msg.sender, s, a); return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        _move(f, to, a);
        return true;
    }

    function _move(address f, address to, uint256 a) private { balanceOf[f] -= a; balanceOf[to] += a; emit Transfer(f, to, a); }
}

/// Minimal stand-in for the ERC-8004 identity registry, so agent registration can be exercised locally.
contract TestIdentityRegistry {
    uint256 public lastId;
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => string) public tokenURI;

    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);

    function register(string calldata agentURI) external returns (uint256 id) {
        id = ++lastId;
        ownerOf[id] = msg.sender;
        tokenURI[id] = agentURI;
        emit Registered(id, agentURI, msg.sender);
    }
}
