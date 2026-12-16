# Demo / video pitch script (2–3 min)

1. (0:00) Problem: "AI agents need to pay. Hand one a wallet and a prompt
   injection drains it. Publish its limit and everyone knows how much to
   squeeze. Agent payments need bounded authority AND confidentiality."
2. (0:25) Show README diagram: "Owner escrows under hash commitments —
   payee, limit, expiry are hidden. The agent only proposes intents."
3. (0:45) Terminal `npm test` — 7 tests pass.
4. (1:05) Terminal `npm run demo`:
   - mandate created, only commitments on-chain
   - compliant 0.01 payment → RELEASED
   - prompt-injected 1.0 payment → BLOCKED, on-chain only an intent hash,
     the 0.02 limit never revealed
   - wrong-payee payment → BLOCKED the same way
   - NEAR Intents 1Click dry quote for the cross-chain leg
5. (2:00) Web demo page: try an over-limit amount, show blocked hash.
6. (2:20) Close: "Bounded authority, confidential by default. Production
   settlement plugs into NEAR Confidential Intents' private shard."

## X post draft (submission requirement)

An AI agent that can pay — but never beyond a mandate nobody can see. 🕶️

Confidential Mandate Agent: funds escrowed under hash commitments (payee,
limit, expiry hidden). Over-limit intents are blocked and recorded on-chain
only as an opaque hash — the limit is never revealed.

Built for @BNBCHAIN Privacy Hackathon, NEAR Intents track.
Code: <repo link> Demo: <website link>
