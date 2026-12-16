# Confidential Mandate Agent 🕶️

**An AI agent that can pay — but never beyond a mandate nobody else can see.**

Built for the **BNB Chain Privacy Hackathon, NEAR Intents (Confidential
Intents) track** — confidential intents for AI agents, DeFi and payments.

## Problem

Give an AI agent a wallet and one prompt injection drains it: worst-case
loss is the entire balance `B`, to any address, with no expiry. Give it a
public spending limit and everyone — competitors, MEV bots, the payee —
learns exactly how much it can be squeezed for: the payee prices to the
limit, strategy leaks, and an attacker knows precisely what is
extractable. Agent payments need both **bounded authority** and
**confidentiality**.

## Solution, in one paragraph

The owner escrows funds under salted hash commitments to a hidden mandate
(payee `P`, cumulative limit `L`, expiry `T`):
`C_L = keccak256(L, s_L)` with a secret 256-bit salt, so recovering `L`
costs ~2^255 hashes even though `L` itself is a guessable round number.
The contract releases only if the reveal matches the commitments, the
caller is the agent, the mandate is unexpired, and cumulative released
`R + amount ≤ L` — hence the invariant `R ≤ min(L, E)` at all times, and
even a stolen agent key can extract at most `min(L, E)`, only to `P`,
only before `T`. A refused intent is recorded only as
`keccak256(amount, payee, nonce)`, which does not contain `L` at all.
Full model, proof sketch, attack table and honest limitations:
**[WHITEPAPER.md](WHITEPAPER.md)**.

## How it works

1. **Owner sets a hidden mandate** — payee, total limit, expiry — and
   escrows funds in `ConfidentialMandate` (Solidity, BSC testnet-ready).
   On-chain there are only salted hash **commitments**
   (`keccak256(payee, salt)` etc.), the escrowed balance, and counters.
2. **Agent proposes a payment intent** and checks it privately against the
   mandate (`agent/mandate.mjs`). The agent never holds owner keys.
3. **Fits the mandate** → the agent reveals payee/limit/expiry + salts in
   that one transaction; the contract verifies the reveal against the
   commitments, checks limit + expiry, and releases.
4. **Doesn't fit** (over-limit, wrong payee, expired) → **blocked**. The
   on-chain record is only `keccak256(amount, payee, nonce)` — an opaque
   intent hash the owner can later verify a reveal against. The amount,
   payee and limit are never revealed by a blocked attempt.
5. **Cross-chain leg** → the agent asks **NEAR Intents 1Click** for a dry
   quote (`agent/oneclick.mjs`, no funds move). In production the release
   settles as a **Confidential Intent** on NEAR's private shard, so even
   settlement details stay shielded.

## Honest privacy scope

- At rest and on blocked attempts: payee/limit/expiry are hidden.
- A successful payment on a public chain is visible in that transaction —
  that is the public-settlement boundary. Confidential Intents (private
  shard, partner access) is the production path that removes it; this repo
  is the commitment-escrow + agent layer that plugs into it.
- This is not ZK. A future version can replace the reveal with a range
  proof so even successful payments hide the limit.

## NEAR Intents integration notes (verified Dec 2026)

- Official 1Click API (`1click.chaindefuser.com`) is **mainnet-only, no
  testnet**. Dry quotes (`dry:true`) are **keyless and free**; a partner
  API key only removes a small fee. Executing needs real funds — this demo
  never sends a deposit.
- Confidential Intents proper run on the private FAR shard behind a
  **partner JWT / private relay** (contact the Defuse team). No public
  testnet.
- [Tidepool](https://www.usetidepool.tech) is a free, keyless, community
  1Click-compatible testnet sandbox (not affiliated with NEAR). Point the
  demo at it with `ONECLICK_BASE=https://www.usetidepool.tech`.

## Run it

```bash
npm install
npm run compile   # solc -> output/ConfidentialMandate.json
npm test          # 9 tests on a local EVM (ganache)
npm run demo      # end-to-end: release + 2 blocked intents + 1Click dry quote
```

Demo web page: open `web/index.html` (static, Vercel-ready).

### Deploy to BSC testnet

```bash
# 1. free tBNB from https://www.bnbchain.org/en/testnet-faucet
# 2. key stays in your terminal env only — never commit or share it
PRIVATE_KEY=0x... node scripts/deploy-bsc-testnet.mjs
```

The deploy script refuses any chainId other than BSC testnet (97).

## Layout

- `contracts/ConfidentialMandate.sol` — commitment escrow
- `agent/mandate.mjs` — private mandate + intent check
- `agent/oneclick.mjs` — NEAR Intents 1Click dry-quote client
- `agent/agent.mjs` — end-to-end demo
- `tests/run.mjs` — 9 tests (7 unit + 200-op randomised property test of
  the invariant `R ≤ min(L, E)` + commitment dictionary-attack test)
- `WHITEPAPER.md` — problem statement, commitment math, invariant proof,
  attack table, comparison, limitations
- `web/index.html` — demo page
- `DEMO_SCRIPT.md` — video pitch script

MIT licensed. Testnet/demo only — not audited, do not use with real funds.
