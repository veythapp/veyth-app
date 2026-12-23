# Internal security review, 23 December 2026

This is the project's own review, carried out with an AI assistant (Claude) that also wrote much of the code.
**It is not an independent audit.** No outside firm has reviewed VEYTH.

**Scope:** contracts, gateway, payer, web app, dependencies, and veyth.xyz from the outside.
**Not covered:** the server's internal configuration, tests with a real browser wallet, and a line-by-line review of the
mathematics in the Fireblocks verifier, which its authors also describe as unaudited.

## Contracts

The review found no way to move funds without both owner signatures, and no way for an agent to exceed its limits.
The deployed contracts cannot be changed, so these points remain:

| Severity | Finding | Status |
|---|---|---|
| Medium | A smart contract wallet, such as a Safe, can create a treasury and deposit but can never withdraw. The same applies to a recovery wallet. | The app refuses the ones it can detect. A contract wallet that is not deployed yet is not detected, and the contract itself does not refuse them. |
| Info | Period budgets use fixed windows. Around a rollover an agent can spend close to two period budgets in a short time. The lifetime budget still holds. | By design |
| Info | Anyone can force ETH into a treasury up to its cap, which blocks deposits until the owner withdraws. | By design |
| Info | After a recovery the old guardian and allowances remain, with agent spending frozen. Check them before unfreezing. | By design |

## Gateway, payer and app

| Severity | Finding | Status |
|---|---|---|
| Medium | A stranger could block an owner from signing in by using up their sign-in attempts. | Fixed |
| Medium | The limit on admin password attempts could be avoided by changing IPv6 addresses. | Fixed: counted per /64 network |
| Medium | One account could fill the server's disk. | Fixed |
| Medium | A payment the payer had taken but not signed could still be tried after an emergency stop. | Fixed. Update your copy of the payer. |
| Low | The payer could record a paid transaction as failed when network nodes were out of step. | Fixed |
| Low | Opening paper trading processed the open orders of every account. | Fixed |
| Info | The sign-in message does not name the website, so a phishing site could ask for the same signature. A stolen session cannot sign treasury transactions. | Open |

## Evidence

- The four medium gateway and payer findings have tests in [`server/test/abuse.test.ts`](../server/test/abuse.test.ts) that failed before the fixes.
- On a private fork of Robinhood Chain, the live verifier agreed with `@noble/post-quantum` on 440 valid and damaged signatures.
- The vendored verifier source matches Fireblocks commit `cca262b`, and the code hashes of the three live contracts match the expected ones.
- 82 contract tests pass, plus an invariant run of 9,000 random calls and 1,500 runs per treasury fuzz test.
- 61 web tests, 19 gateway tests and three browser flows pass. `npm audit` reported no known vulnerabilities.
