# Confidential Mandate Agent — Technical Note

**Bounded authority for AI agents, without publishing the bounds.**

Version 0.1 · BNB Chain Privacy Hackathon, NEAR Intents (Confidential
Intents) track · Testnet/demo only, not audited, do not use with real funds.

This note states the problem precisely, defines the construction, proves
the safety invariant by induction over the contract's state transitions,
quantifies the confidentiality argument, and lists what the construction
does **not** achieve. Where a claim is computational rather than absolute,
it says so.

---

## 1. The problem

An AI agent that can pay is useful exactly in proportion to the authority
it is given, and dangerous in the same proportion. Two failure modes
bracket the design space:

**Failure mode A — the agent holds a raw key.**
Loss is unbounded: a single prompt injection, a compromised tool, or a
malicious instruction in fetched content can transfer the entire balance
to an attacker-chosen address. Formally, if the wallet holds `B`, worst
case loss is `B`, the destination is adversarial, and there is no expiry.
The agent's *judgement* is the only security boundary, and judgement is
precisely what prompt injection defeats.

**Failure mode B — the agent holds a public mandate.**
Escrow the funds and publish the rules (payee `P`, total limit `L`,
expiry `T`) on-chain, and loss becomes bounded — but the bounds are now
public information, and public bounds are an attack surface:

- The **payee** learns `L` and can price to exactly `L` ("squeeze to the
  limit"). Negotiation leverage is destroyed by construction.
- **Competitors** learn the agent's budget and counterparty — strategy
  leakage.
- **MEV / front-running actors** learn when and how much value will move.
- An **attacker** who compromises or injects the agent knows exactly how
  much is extractable and where it can go, and can optimise the attack
  (e.g. stay just under any monitoring threshold derived from `L`).

**The problem, stated exactly:** give an agent *enforceable* payment
authority — a contract, not the agent's judgement, decides what may be
paid — while keeping the parameters of that authority (`P`, `L`, `T`)
confidential from everyone except the owner and the agent, in particular
on every attempt that is *refused*.

Note the asymmetry that makes this tractable: a refused attempt moves no
money, so nothing about it needs to be public except that it was refused.
A successful payment on a public chain is inherently visible (§9). The
construction below hides the mandate at rest and on every block, and is
honest about the settlement boundary.

## 2. Model and notation

Parties:

- **Owner** `O` — funds the mandate, sets the rules, can refund.
- **Agent** `A` — an AI system (or any program) holding its own key; it
  proposes payments. It is assumed *manipulable*: prompt injection and
  even full key compromise are in the threat model.
- **Payee** `P` — the only address that may ever receive funds.
- **Public** — everyone else, including the payee, competitors, MEV
  actors, and chain observers. The public sees all on-chain state,
  calldata, events, and timing.

Mandate parameters (private): payee `P`, cumulative limit `L` (wei),
expiry `T` (unix seconds). Public parameters: owner `O`, agent `A`,
escrowed amount `E`, cumulative released `R`, counters, and three
commitments (§3). The limit is **cumulative over the mandate's life**,
not per-payment: the contract enforces `R + amount ≤ L` at every release.

Assumptions:

1. `keccak256` is preimage- and second-preimage-resistant at the
   256-bit level (standard assumption for a 256-bit hash; collision
   resistance ~128 bits by the birthday bound, which is not the binding
   constraint here — see §4).
2. Salts and nonces are uniform 256-bit values from a CSPRNG
   (`ethers.randomBytes(32)`), kept secret by owner/agent.
3. The chain executes the contract as written; `block.timestamp` is
   accurate to within seconds (validator skew).
4. The owner's key is not compromised (owner compromise is out of scope:
   the owner can always refund, by design).

## 3. Construction

For each mandate parameter `v ∈ {P, L, T}` with independent salt `s_v`:

```
C_v = keccak256( abi.encode(v, s_v) )        s_v ← {0,1}^256 uniform
```

`createMandate(agent, C_P, C_L, C_T)` escrows `E` wei. On-chain state is
`(O, A, C_P, C_L, C_T, E, R=0, releasedCount, blockedCount, refunded)`.

The agent screens every proposed intent `(payee', amount)` privately
(`agent/mandate.mjs: checkIntent`): payee must equal `P`, current time
must be `≤ T`, and `R + amount ≤ L`.

- **Intent fits.** The agent calls `proposePayment` revealing
  `(P, s_P, L, s_L, T, s_T, amount)`. The contract checks, in order:
  caller is `A`; not refunded; `amount > 0`; each reveal hashes to its
  commitment; `block.timestamp ≤ T`; `R + amount ≤ L`;
  `R + amount ≤ E`. Only then does it set `R += amount` and transfer.
- **Intent does not fit.** The agent calls `recordBlocked(id, I)` where

  ```
  I = keccak256( abi.encode(amount, payee', nonce) ),   nonce ← {0,1}^256
  ```

  Only `I`, the mandate id, and the timestamp become public. The owner,
  who can be told `(amount, payee', nonce)` off-chain, can verify the
  record; nobody else can extract anything from `I` (§5).
- **Refund.** The owner may at any time reclaim `E − R`; the mandate is
  then permanently closed (`refunded = true` is set before the transfer).

State is updated before every external call (checks-effects-interactions),
so a re-entrant payee/owner contract observes the already-updated `R` /
`refunded` and cannot exceed the limit or double-refund.

## 4. Commitment security: hiding and binding

The mandate parameters are *low-entropy*: `L` is a round number
(e.g. 0.02 BNB), `T` is a plausible timestamp, `P` may be guessable.
This is exactly the case where an unsalted hash fails completely: if the
chain stored `keccak256(L)`, an attacker enumerates candidate limits —
say every multiple of 0.001 up to 10, i.e. 10⁴ candidates — hashes each,
and matches in microseconds. Confidentiality would be zero.

The salt changes the search space multiplicatively. To test a candidate
limit `L'`, the attacker must also guess `s_L`:

```
work to recover L  =  |candidate limits| × 2^256  hash evaluations
```

Even granting the attacker only *one* candidate (`|candidates| = 1`,
they know the limit is one of a single value and merely want to confirm
it), confirmation requires finding the 256-bit salt: expected `2^255`
evaluations for a preimage search over the salt space. At a physically
absurd `10^18` hashes/second (exascale, far beyond all deployed mining
hardware combined for keccak), that is

```
2^255 / 10^18 s  ≈  5.8 × 10^58 s  ≈  1.8 × 10^51 years.
```

For calibration, the age of the universe is ~1.4 × 10¹⁰ years. The salt
does not make the limit "hard" to brute-force; it makes the question
physically meaningless. Each parameter uses an *independent* salt, so
learning one parameter (e.g. the payee, after a payment) gives no help
against the others.

**Hiding** is therefore *computational*, not information-theoretic: an
unbounded adversary could in principle enumerate `(v, s)` pairs. We do
not claim otherwise. This is the same class of assumption as the
signature scheme securing the chain itself.

**Binding**: after `C_L` is published, the agent (or owner) cannot later
claim a different limit `L* ≠ L`. Doing so requires `(L*, s*)` with
`keccak256(L*, s*) = C_L` — a second-preimage attack on a fixed 256-bit
output, expected work `2^256`. (The 128-bit birthday bound applies to
finding *any* colliding pair, which does not help here: the commitment
is already fixed on-chain, so the attacker needs a collision *with that
specific value*.) Binding is what makes the mandate a commitment rather
than a suggestion: the limit the contract enforces at release is
provably the limit the owner chose at creation.

## 5. What a blocked attempt leaks

A block publishes exactly: mandate id, intent hash `I`, block timestamp,
and increments `blockedCount`. Consider what an observer can infer:

- **Amount / payee**: recovering them from `I` requires inverting
  `keccak256(amount, payee', nonce)` where `nonce` is a fresh uniform
  256-bit value. Even if the observer enumerates every plausible
  `(amount, payee')` pair, each guess must be paired with the unknown
  nonce: work `≈ 2^256` as in §4. `I` is, computationally, a random
  256-bit string independent of the intent.
- **The limit `L`**: `I` does not contain `L` at all. A block is
  consistent with *every* possible limit (the intent may have failed on
  payee or expiry instead), so the observer's posterior over `L` is
  unchanged by the hash itself.
- **Metadata (honest leakage)**: the *existence, count, and timing* of
  blocked attempts are public, as are `O`, `A`, and `E`. An observer
  learns "the agent tried something impermissible at time t" — which is
  arguably a feature (an auditable refusal trail) — but not what.
- **Oracle leakage (residual, §8)**: an attacker who *controls* the
  agent's proposals and observes release-vs-block outcomes gets one bit
  per attempt and could binary-search `L` in `⌈log2(range/resolution)⌉`
  attempts *if* payments to the true payee are observable. In the
  current version this is mostly moot — the first successful release
  reveals `L` in calldata anyway (§9) — but it bounds what any
  mandate system can promise against a fully adversarial proposer, and
  motivates rate-limiting, owner alerts on blocks, and mandate rotation
  in production.

## 6. Safety invariant and proof sketch

**Theorem (bounded, directed, expiring authority).** For every mandate,
at all times:

1. `R ≤ min(L, E)` — cumulative release never exceeds the committed
   limit or the escrow.
2. Every wei released went to the committed payee `P`.
3. Every release occurred in a block with `block.timestamp ≤ T`, in a
   transaction sent by the agent `A`, while the mandate was not refunded.
4. **Funds conservation (accounting):**
   `E = R + remaining`, where `remaining = E − R` is exactly what a
   refund returns; after refund, no further release or block-recording
   is possible. (Raw contract balance may exceed the sum of remainings
   only if ether is force-sent via `selfdestruct`/coinbase; accounting
   is per-mandate and unaffected.)

**Proof sketch (induction over transitions).** Initially `R = 0 ≤
min(L, E)` and nothing has been released. The only transitions are:

- `createMandate`: creates fresh state with `R = 0`; invariant holds
  trivially. `L` is fixed from this moment by binding (§4).
- `proposePayment`: all checks precede all effects, and any failed check
  reverts the whole transaction (EVM atomicity), leaving state
  unchanged. If it succeeds, then by the commitment checks the revealed
  `(P, L, T)` are the committed values (binding), caller `= A`,
  `block.timestamp ≤ T`, and `R + amount ≤ L` and `≤ E` were verified
  against the *pre-state* `R`. The effect sets `R' = R + amount`, hence
  `R' ≤ min(L, E)`, and transfers `amount` to `P` and no one else.
  `R` is updated *before* the external call, so any re-entrant call
  observes `R'` and is itself subject to the same checks — the invariant
  is preserved under reentrancy.
- `recordBlocked`: moves no funds, changes only `blockedCount` and the
  `blockedIntents` map. Invariant trivially preserved.
- `refund`: sets `refunded = true` before transferring `E − R` to `O`;
  thereafter `proposePayment` and `recordBlocked` revert, and a second
  `refund` reverts. Conservation: `R` (paid to `P`) `+ (E − R)`
  (returned to `O`) `= E`. ∎

**Corollary (compromise bound).** Even with the agent's key *and* the
full mandate plaintext, an attacker's total extraction is at most
`min(L, E)`, payable only to `P`, only before `T`. Compare failure mode
A: extraction `B` (entire balance), to any address, at any time. The
mandate converts an unbounded, undirected risk into a bounded, directed,
expiring one — and the bound `L` is itself confidential until first use.

## 7. Comparison

| Approach | Loss bound if agent compromised | Destination constrained | Expiry | Limit/payee confidential | Refusals auditable |
|---|---|---|---|---|---|
| Raw key in agent | Entire balance `B` | No | No | n/a | No |
| Multisig (agent 1-of-n) | `B` if threshold met by collusion/compromise; else 0 but agent cannot act alone | No | No | No (signers public) | Partially |
| Session key with public policy | Policy limit | Policy-dependent | Yes | No — policy is on-chain | Yes |
| Public mandate escrow (e.g. OrbitGuard-style) | `min(L, E)` | Yes, `P` | Yes | **No** — `P, L, T` public from creation | Yes, but block reveals parameters |
| **This construction** | `min(L, E)` | Yes, `P` | Yes | **Yes** at rest and on every block; revealed at first successful release (§9) | Yes — hash-only record, owner-verifiable |

## 8. Attack analysis

| Attack | Effect here | Mitigation / residual risk |
|---|---|---|
| Prompt injection (agent manipulated, key safe) | Agent proposes impermissible intents; contract refuses anything outside `(P, L, T)`. Worst case: payments to `P` up to `L` that the owner didn't intend *in spirit* but authorised *in mandate*. | Mandate is the security boundary, not agent judgement. Keep `L` small, `T` short, one mandate per task. Blocked attempts leave an auditable hash trail. |
| Agent key compromise | Attacker can do anything the agent can: extract ≤ `min(L, E)`, only to `P`, only before `T`. Cannot redirect, cannot exceed, cannot extend. | Bound is the mitigation. Owner can refund instantly on detection, closing the mandate. |
| Replay of a release transaction | A replayed `proposePayment` is just another payment: counted in `R`, still subject to `R + amount ≤ L`. No double-spend beyond the limit exists to replay. | Cumulative (not per-payment) limit. |
| Replay of a blocked record | Same `I` re-recorded increments `blockedCount`, overwrites timestamp. Only the agent can call it. | Cosmetic griefing by a compromised agent; funds unaffected. Production: track seen hashes, reject duplicates. |
| Front-running the reveal | A mempool observer sees `(P, L, T, salts)` before settlement — but only `A` can call `proposePayment`, so they cannot steal or redirect the payment. They do learn the mandate early. | Secrecy of a mandate ends at its first release regardless (§9); treat mandates as one-epoch and rotate. Private-mempool submission narrows the window. |
| Salt / mandate plaintext leakage | Attacker learns `(P, L, T)` (confidentiality lost) but still cannot move funds without the agent key; contract checks are unchanged. | Protect salts like keys. If leaked, refund and re-issue with fresh salts. |
| Brute force of commitments | §4: ~`2^255` expected work even for a single candidate value. | 256-bit independent salts. |
| Expiry race / timestamp skew | Release near `T` may succeed or revert depending on validator timestamp (seconds of skew). | Set `T` with margin; skew is seconds, mandates are minutes-to-days. |
| Oracle probing (§5) | Adversarial proposer learns 1 bit/attempt (release vs block). | Rate-limit proposals, alert owner on blocks, rotate mandate after any block. Mostly moot pre-ZK since first release reveals `L`. |
| Re-entrant payee/owner | Observes updated `R` / `refunded`; all checks re-applied. | Checks-effects-interactions throughout. |
| Owner key compromise | Attacker can refund to owner address (themselves only if they also control that address's key — same key) and create mandates. | Out of scope; owner key hygiene is assumed, as in every escrow. |

## 9. Limitations (stated plainly)

1. **Not zero-knowledge.** Confidentiality is commitment-based. The
   first successful release reveals `(P, L, T)` in calldata, permanently,
   for that mandate. After that, blocks on the same mandate hide only the
   attempted amount/payee, not the (now known) limit. **Operational
   consequence: one mandate per task/epoch; rotate after first use if
   continued confidentiality matters.**
2. **Successful settlement is public** on a public chain — amount,
   payee, timing. This is a property of public settlement, not of this
   contract; §10 describes the production path that removes it.
3. **Metadata is public**: owner, agent, escrow size `E`, counters,
   block timing. `E` itself bounds `L` from above in an observer's mind
   (`L` larger than `E` is pointless), so escrow close to `L` leaks an
   upper bound. Escrowing `E ≫ L` weakens that inference at capital cost.
4. **The agent knows the mandate.** Confidentiality is against the
   public and the payee, not against the agent. A mandate the agent
   cannot read requires ZK/MPC evaluation (§11).
5. **Demo scope**: local EVM tests + BSC testnet deploy script; the
   NEAR leg is a dry quote, not a settled confidential intent. Not
   audited.

## 10. NEAR Intents integration architecture

NEAR Intents separates *expressing* an outcome ("pay X to Y on chain Z")
from *executing* it (solvers compete to fill). Confidential Intents run
that flow on a private shard so intent contents and settlement are
shielded. The mandate layer composes with it as the *authorisation*
layer, which intents alone do not provide:

```
Owner ──createMandate(C_P, C_L, C_T) + escrow E──▶ ConfidentialMandate (BNB Chain)
Agent ──intent (payee', amount)──▶ private check vs (P, L, T)
        ├─ fails ─▶ recordBlocked(I)            [public: hash only]
        └─ fits  ─▶ 1Click dry quote (cross-chain pricing, no funds move)
                    └─▶ release: reveal verified vs commitments,
                        R += amount ≤ L, settle ──▶ production: Confidential
                        Intent on NEAR private shard (shielded settlement)
Owner ──refund(E − R) at any time──▶ mandate closed
```

Verified integration facts (Dec 2026): the official 1Click API is
mainnet-only with no public testnet; dry quotes (`dry: true`) are
keyless and free, which is what `agent/oneclick.mjs` uses — the demo
never sends a deposit. Confidential Intents proper sit behind partner
access (private relay/JWT via the Defuse team), so shielded settlement
is the documented production path, not a demo claim. The commitment
escrow is chain-agnostic EVM and deploys to BSC testnet (chainId 97
enforced by the deploy script).

## 11. Future work

- **ZK range proof instead of reveal**: prove `R + amount ≤ L` and
  payee-membership against `C_L, C_P` without revealing `L` or `P`, so
  confidentiality survives successful payments and mandates become
  reusable. This is the single highest-value upgrade; the commitment
  format was chosen to be proof-friendly (hash commitments over field-
  encodable values).
- **Confidential settlement** via NEAR Confidential Intents partner
  access, removing limitation 2.
- **Duplicate-block rejection + proposal rate limiting** (§8), owner
  alerting on `PaymentBlocked`.
- **Per-payment sub-limits and velocity limits** as additional committed
  parameters (`L` cumulative, `l` per-payment, `k` payments/day), same
  commitment pattern.
- **Formal verification** of the §6 invariant (the transition system is
  small: 4 entry points, monotone `R`, single boolean latch).

## 12. Verification

`npm test` runs, on a local EVM (ganache):

- 7 unit tests: compliant release; over-limit revert despite correct
  reveal; wrong-salt revert; non-agent rejection; blocked attempt
  recorded hash-only with funds untouched; private-check reasons
  (wrong payee / expired / over-limit); refund closes the mandate.
- Property tests: a seeded randomised sequence of 200 operations
  (compliant, over-limit, wrong-salt, non-agent, blocked-record, and
  refund attempts interleaved) asserting after *every* operation that
  `R ≤ min(L, E)`, payee receipts equal `R` exactly, blocked counters
  match, and no operation succeeds outside the mandate; plus a
  commitment test showing identical limits under different salts yield
  unrelated commitments and dictionary candidates without the salt never
  match.

The property test is the executable form of §6: the theorem is the
specification, the randomised sequence is 200 attempts to falsify it.
