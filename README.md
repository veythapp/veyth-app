<p align="center">
  <img src="docs/banner.png" alt="VEYTH. A treasury your AI agents can't overspend" width="100%">
</p>

<p align="center">
  <b>Two owner signatures · Budgets enforced on-chain · Keys that stay with you</b>
</p>

<p align="center">
  <a href="https://veyth.xyz">veyth.xyz</a> ·
  <a href="https://veyth.xyz/app">App</a> ·
  <a href="#how-a-payment-travels">How it works</a> ·
  <a href="#agents">Agents and MCP</a> ·
  <a href="#build-and-run">Build and run</a> ·
  <a href="#verify-dont-trust">Verify</a> ·
  <a href="https://robinhoodchain.blockscout.com/address/0x11106442c9112c9D7f913B6323e795F474a96366">Contract</a> ·
  <a href="https://x.com/veythxyz">@veythxyz</a>
</p>

<p align="center">
  <img alt="Solidity 0.8.30" src="https://img.shields.io/badge/contracts-Solidity%200.8.30-1b44e4?style=flat-square&logo=solidity">
  <img alt="ML-DSA-44" src="https://img.shields.io/badge/signatures-ECDSA%20%2B%20ML--DSA--44-0c0e13?style=flat-square">
  <img alt="Robinhood Chain" src="https://img.shields.io/badge/network-Robinhood%20Chain-0c0e13?style=flat-square">
  <img alt="MCP" src="https://img.shields.io/badge/agents-MCP-0c0e13?style=flat-square">
  <img alt="Not audited" src="https://img.shields.io/badge/audit-none%20yet-c22a20?style=flat-square">
</p>

---

**VEYTH is an ETH treasury with a budget for each AI agent, enforced by the contract.**
You deposit ETH and give each agent its own limits, recipients and end date. The agent pays from the treasury with its
own wallet, and the contract refuses anything outside those limits, even if the agent or its prompt is compromised.

Withdrawals and new limits need two signatures from the owner: the wallet (ECDSA) and a post-quantum key (ML-DSA-44,
[FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)). Breaking one of them is not enough.

> [!WARNING]
> VEYTH is experimental and has not been audited. On Robinhood Chain every treasury is capped at **0.001 ETH**, ETH only.
> Deposit only what you could lose.

## How a payment travels

```mermaid
flowchart LR
    O["Owner<br/><sub>wallet + post-quantum key</sub>"] -- "signs the budget twice" --> T["Treasury contract<br/><sub>limits, recipients, end date</sub>"]
    A["Agent wallet<br/><sub>asks to pay</sub>"] -- "payment" --> T
    T -- "inside the limits" --> R["Approved recipient"]
    T -. "outside the limits" .-> X["Refused"]
    G["Guardian"] -- "can only freeze" --> T
```

1. **Make your key.** The post-quantum key is created in your browser and never sent to a server. You download an
   encrypted backup (Argon2id) and restore it once before any money depends on it.
2. **Create the treasury.** Your wallet deploys a contract tied to both keys. There is no admin and no override.
3. **Set an allowance.** Pick the agent, its limits, up to eight recipients and an end date. Both keys sign.
4. **The agent pays.** Every payment is checked on-chain before any ETH moves.

### What the contract refuses

| When an agent tries to | Contract error |
|---|---|
| Pay more than the per-payment limit | `PerTxCapExceeded` |
| Go over the budget for the period | `PeriodCapExceeded` |
| Go over the lifetime budget | `TotalCapExceeded` |
| Pay an address you did not approve | `BadRecipient` |
| Spend after the end date | `AllowanceExpired` |
| Spend while the treasury is frozen | `TreasuryFrozen` |

### Who can do what

| | Owner | Agent | Guardian | Gateway |
|---|---|---|---|---|
| Withdraw or change limits | **Yes**, with both keys | No | No | No |
| Pay approved recipients | Through a withdrawal | **Yes**, within its limits | No | No |
| Freeze agent spending | **Yes** | No | **Yes** | No |
| Unfreeze | **Yes**, with both keys | No | No | No |
| Hold a wallet or owner key | Its own | Its own | Its own | **Never** |

An agent signs with a normal wallet key, so treat each limit as money you could lose.

### If you lose a key

- **Replace key** swaps the post-quantum key. It needs the wallet, the old key and the new one.
- **Recovery** lets a second wallet, with its own key file, take over after a waiting period of 3 to 30 days. The owner
  can cancel it while it waits. Set it up beforehand: without it, a lost wallet or key file locks the funds for good.

## Agents

- **Runs.** Agents use [OpenRouter](https://openrouter.ai) models, with a spending limit per run.
- **Payer.** A small program on your own computer holds the agent's wallet, encrypted, and makes the approved payments.
  The gateway only queues requests.
- **MCP.** Connect any MCP client with a token that has only the permissions you choose:

| Permission | Tools |
|---|---|
| `treasury:read` | `treasury_get`, `allowance_get`, `guard_evaluate` |
| `treasury:prepare` | `treasury_spend_prepare` (an unsigned transaction) |
| `treasury:pay` | `agents_list`, `payment_request`, `payment_get` |
| `trade:paper` | `market_get`, `paper_account_get`, `trade_order`, `trade_cancel`, `trade_history` (simulated, no real money) |
| `audit:read` | `audit_history`, `radar_status`, `radar_incidents` |

- **Monitor.** An activity log, warnings, and one switch that stops everything the gateway does for your agents.

## Repository

```
contracts/         Solidity (Foundry)
  src/             treasury, factory, key registry, authorisation (EIP-712)
  src/vendor/      ML-DSA-44 verifier by Fireblocks, unmodified
  dev/             contracts for the local network only
  test/            unit, invariant, gas and NIST ACVP tests
web/               the website and app (React 19, Vite, viem)
  src/crypto/      keys, signatures and encrypted backups, all in the browser
  src/chain/       wallet, transactions, treasury reads
  scripts/         local network, browser tests, rehearsal, deployment
server/            the gateway (Node, SQLite): sign-in, agents, MCP, payment queue, admin
  src/payer.ts     the payer, run on your own computer
```

## Build and run

Requirements: Node.js 24+ and [Foundry](https://getfoundry.sh) 1.10+.

```sh
git clone https://github.com/veythapp/veyth-app && cd veyth-app
cd server && npm install
cd ../web && npm install
npm run contracts    # compile the contracts and write the ABI
npm run local        # local network, gateway and app on http://127.0.0.1:5173
```

Choose "Local test wallet" when you connect. Account 1 is the owner, the others can be an agent or a guardian. The local
network starts empty every time.

**Tests**

```sh
cd contracts && forge test
cd server && npm test
cd web && npm test && npm run test:e2e    # e2e uses your installed Chrome
```

**Payer.** Open an agent, choose Payments, then **Connect a payer**, and run the command it shows in `server/`:
`node src/payer.ts <token> <gateway address>`. Later, `node src/payer.ts` is enough. The encrypted wallet is stored in `server/payer-data/`.

**Online.** Copy `server/env.example` to `server/.env`, fill it in, then `cd web && npm run online`. It builds the app and
serves it with the gateway from one address on port 8787. The host needs HTTPS and a persistent disk for `server/data/`.
Changes made in `/admin` are live within seconds, without a new build.

**Your own deployment**

```sh
cd web
npm run rehearse                            # the whole flow on a private copy of Robinhood Chain, free
npm run deploy                              # checks the real network and shows the cost, sends nothing
cast wallet import veyth --interactive      # once: stores your deploy key, encrypted
npm run deploy -- --send                    # sends a real transaction
```

`--send` stops while `web/public/deployments/4663.json` exists, so a second factory cannot hide the first by accident.

## Verify, don't trust

| Robinhood Chain (4663) | Address |
|---|---|
| Factory | [`0x11106442c9112c9D7f913B6323e795F474a96366`](https://robinhoodchain.blockscout.com/address/0x11106442c9112c9D7f913B6323e795F474a96366) |
| ML-DSA-44 verifier | [`0x24D4bCd682dc47b081Cfe49281B7E6E6b5A53FD7`](https://robinhoodchain.blockscout.com/address/0x24D4bCd682dc47b081Cfe49281B7E6E6b5A53FD7) |
| Key registry | [`0x6985bF95a702CDc20e4D0C56cafA55d6B907D557`](https://robinhoodchain.blockscout.com/address/0x6985bF95a702CDc20e4D0C56cafA55d6B907D557) |

- **The factory is not a token.** It creates treasuries. Do not send funds to it.
- **Own a treasury with a normal wallet account**, not a smart contract wallet such as a Safe. The contract only accepts signatures
  made by a wallet key, so a contract wallet could deposit but never withdraw. The app refuses the ones it can detect.
- **The factory accepts one verifier and one registry**, both pinned by address and code hash in
  [`VeythTreasuryFactory.sol`](contracts/src/VeythTreasuryFactory.sol). The verifier and the registry were already on the
  network; VEYTH did not deploy them.
- **The app checks the factory's code hash** before it creates a treasury. The expected hash is:
  ```
  0xc8d97910d9689fa05ceba130f32223762466409b18c0357411e5e0895d27ae1a
  ```
- **The official links** are [veyth.xyz](https://veyth.xyz) and [@veythxyz](https://x.com/veythxyz) on X.
- **VEYTH never asks for your seed phrase, key file or password.**

Found a security issue? Please report it through **Security → Report a vulnerability** on this repository rather than in a
public issue.

## License

The contracts and the cryptography library are adapted from the MIT-licensed Qyron Post-Quantum project and keep its notice:
[`contracts/LICENSE`](contracts/LICENSE), [`web/src/crypto/LICENSE`](web/src/crypto/LICENSE).

Third-party code keeps its own license: the [ML-DSA-44 verifier](contracts/src/vendor/fireblocks-mldsa/LICENSE) by
Fireblocks (MIT) and [forge-std](contracts/lib/forge-std) (MIT or Apache-2.0). Logo shapes come from Simple Icons (CC0).
