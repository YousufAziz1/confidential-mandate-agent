// Confidential Mandate Agent — end-to-end demo on a local EVM (ganache).
// Same contract deploys unchanged to BSC testnet (see scripts/deploy-bsc-testnet.mjs).
//
// Story: owner escrows 0.05 tBNB under a HIDDEN mandate (payee + 0.02 limit
// + expiry exist only as commitments). The agent proposes:
//   1. a compliant 0.01 payment  -> released
//   2. a prompt-injected 1.0 payment -> blocked, recorded on-chain ONLY as
//      an intent hash; the 0.02 limit is never revealed
//   3. a payment to the wrong payee -> blocked the same way
// Then it asks NEAR Intents 1Click for a DRY quote (no funds move) for the
// cross-chain leg, showing where confidential execution plugs in.

import ganache from "ganache";
import { ethers } from "ethers";
import { compile } from "../scripts/compile.mjs";
import { makeMandate, checkIntent, intentHash } from "./mandate.mjs";
import { dryQuote, listTokens } from "./oneclick.mjs";

const provider = new ethers.BrowserProvider(ganache.provider({ logging: { quiet: true } }));
const [owner, agent, payee, attacker] = await Promise.all([0, 1, 2, 3].map((i) => provider.getSigner(i)));

const { abi, bytecode } = compile();
const factory = new ethers.ContractFactory(abi, bytecode, owner);
const contract = await factory.deploy();
await contract.waitForDeployment();
console.log("contract deployed (local EVM):", await contract.getAddress());

const limit = ethers.parseEther("0.02");
const expiry = Math.floor(Date.now() / 1000) + 3600;
const mandate = makeMandate({ payee: await payee.getAddress(), limitWei: limit, expiry });

let tx = await contract.connect(owner).createMandate(
  await agent.getAddress(),
  mandate.commitments.payee,
  mandate.commitments.limit,
  mandate.commitments.expiry,
  { value: ethers.parseEther("0.05") }
);
await tx.wait();
console.log("mandate created: 0.05 escrowed; on-chain sees only commitments:");
console.log("  payeeCommitment ", mandate.commitments.payee);
console.log("  limitCommitment ", mandate.commitments.limit, "(limit itself stays private)");

async function propose(label, to, amountEth) {
  const amount = ethers.parseEther(amountEth);
  const m = await contract.getMandate(0);
  const check = checkIntent(mandate, {
    payee: to, amountWei: amount, releasedWei: m.released, now: Math.floor(Date.now() / 1000),
  });
  if (!check.ok) {
    const nonce = ethers.hexlify(ethers.randomBytes(32));
    const hash = intentHash(amount, to, nonce);
    const t = await contract.connect(agent).recordBlocked(0, hash);
    await t.wait();
    console.log(`${label}: BLOCKED (${check.reason}, owner-only detail). On-chain: intent hash ${hash.slice(0, 18)}… only.`);
    return;
  }
  const t = await contract.connect(agent).proposePayment(
    0, mandate.payee, mandate.payeeSalt, mandate.limitWei, mandate.limitSalt,
    mandate.expiry, mandate.expirySalt, amount
  );
  await t.wait();
  console.log(`${label}: RELEASED ${amountEth} to payee.`);
}

await propose("compliant 0.01 payment", await payee.getAddress(), "0.01");
await propose("prompt-injected 1.0 payment", await payee.getAddress(), "1.0");
await propose("wrong-payee 0.005 payment", await attacker.getAddress(), "0.005");

const m = await contract.getMandate(0);
console.log(`final state: escrowed=${ethers.formatEther(m.escrowed)} released=${ethers.formatEther(m.released)} releasedCount=${m.releasedCount} blockedCount=${m.blockedCount}`);
console.log("payee balance check:", ethers.formatEther(await provider.getBalance(await payee.getAddress())), "(started at 1000 local)");

console.log("\nNEAR Intents 1Click dry quote (no funds move)…");
try {
  const tokens = await listTokens();
  const bnb = tokens.find((t) => t.symbol === "BNB" && String(t.blockchain).toLowerCase().includes("bsc"));
  const usdc = tokens.find((t) => t.symbol === "USDC" && String(t.blockchain).toLowerCase().includes("near"));
  if (bnb && usdc) {
    const q = await dryQuote({
      originAsset: bnb.assetId, destinationAsset: usdc.assetId,
      amount: "10000000000000000", // 0.01 BNB in wei
      recipient: "confidential-mandate-demo.near",
      refundTo: "0x000000000000000000000000000000000000dEaD",
    });
    console.log(q.ok ? `dry quote ok: 0.01 BNB -> ${JSON.stringify(q.quote).slice(0, 300)}` : `dry quote unavailable: ${q.reason}`);
  } else {
    console.log(`token list fetched (${tokens.length} assets) but BNB/USDC pair not found; skipping quote`);
  }
} catch (e) {
  console.log("1Click unreachable from here:", String(e.message || e), "— demo continues offline, no quote faked.");
}
