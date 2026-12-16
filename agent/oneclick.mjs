// NEAR Intents 1Click integration (dry quotes only — no funds move).
//
// Verified Dec 2026:
// - Official 1Click API is mainnet-only, no testnet. Dry quotes
//   (dry:true) are keyless and free; an API key only removes a small fee.
//   Executing a swap needs real mainnet funds, so this demo NEVER sends a
//   deposit. It only asks: "what would this payment intent cost/return?"
// - Confidential Intents proper run on NEAR's private shard (FAR) behind a
//   partner JWT / private relay (contact Defuse). No public testnet.
// - Tidepool (usetidepool.tech) is a free, keyless, community 1Click-
//   compatible testnet sandbox. Set ONECLICK_BASE=https://www.usetidepool.tech
//   to quote against testnet instead. It is not affiliated with NEAR.

const BASE = process.env.ONECLICK_BASE || "https://1click.chaindefuser.com";

export async function listTokens() {
  const r = await fetch(`${BASE}/v0/tokens`);
  if (!r.ok) throw new Error(`tokens HTTP ${r.status}`);
  return r.json();
}

/// Dry quote: preview pricing for an intent, no deposit address committed.
/// Returns null (with reason) if the API is unreachable — the demo must
/// still work offline, and it must never fake a quote.
export async function dryQuote({ originAsset, destinationAsset, amount, recipient, refundTo }) {
  try {
    const r = await fetch(`${BASE}/v0/quote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dry: true,
        swapType: "EXACT_INPUT",
        slippageTolerance: 100,
        originAsset,
        destinationAsset,
        amount: String(amount),
        depositType: "ORIGIN_CHAIN",
        refundType: "ORIGIN_CHAIN",
        recipient,
        recipientType: "DESTINATION_CHAIN",
        refundTo,
        deadline: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}: ${JSON.stringify(body).slice(0, 200)}` };
    return { ok: true, quote: body.quote ?? body };
  } catch (e) {
    return { ok: false, reason: String(e.message || e) };
  }
}
