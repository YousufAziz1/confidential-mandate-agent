import ganache from "ganache";
import { ethers } from "ethers";
import assert from "node:assert";
import { compile } from "../scripts/compile.mjs";
import { makeMandate, checkIntent, intentHash } from "../agent/mandate.mjs";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("ok -", name); }
  catch (e) { console.error("FAIL -", name, "\n", e.message); process.exitCode = 1; }
}

const provider = new ethers.BrowserProvider(ganache.provider({ logging: { quiet: true } }));
const [owner, agent, payee, other] = await Promise.all([0, 1, 2, 3].map((i) => provider.getSigner(i)));
const { abi, bytecode } = compile();
const contract = await new ethers.ContractFactory(abi, bytecode, owner).deploy();
await contract.waitForDeployment();

const expiry = Math.floor(Date.now() / 1000) + 3600;
const mandate = makeMandate({ payee: await payee.getAddress(), limitWei: ethers.parseEther("0.02"), expiry });
await (await contract.connect(owner).createMandate(
  await agent.getAddress(), mandate.commitments.payee, mandate.commitments.limit,
  mandate.commitments.expiry, { value: ethers.parseEther("0.05") }
)).wait();

const reveal = (amt) => [0, mandate.payee, mandate.payeeSalt, mandate.limitWei, mandate.limitSalt, mandate.expiry, mandate.expirySalt, amt];

await test("compliant payment released", async () => {
  const bal = async () => BigInt(await provider.send("eth_getBalance", [await payee.getAddress(), "latest"]));
  const before = await bal();
  await (await contract.connect(agent).proposePayment(...reveal(ethers.parseEther("0.01")))).wait();
  const after = await bal();
  assert.equal(after - before, ethers.parseEther("0.01"));
});

await test("over-limit payment reverts even with correct reveal", async () => {
  await assert.rejects(contract.connect(agent).proposePayment(...reveal(ethers.parseEther("0.02"))));
});

await test("wrong salt reveal reverts", async () => {
  const bad = reveal(ethers.parseEther("0.001"));
  bad[4] = ethers.hexlify(ethers.randomBytes(32));
  await assert.rejects(contract.connect(agent).proposePayment(...bad));
});

await test("non-agent cannot propose or record blocked", async () => {
  await assert.rejects(contract.connect(other).proposePayment(...reveal(ethers.parseEther("0.001"))));
  await assert.rejects(contract.connect(other).recordBlocked(0, ethers.ZeroHash));
});

await test("blocked attempt recorded as hash only, counters move, funds don't", async () => {
  const hash = intentHash(ethers.parseEther("1.0"), await payee.getAddress(), ethers.hexlify(ethers.randomBytes(32)));
  await (await contract.connect(agent).recordBlocked(0, hash)).wait();
  const m = await contract.getMandate(0);
  assert.equal(m.blockedCount, 1n);
  assert.equal(m.released, ethers.parseEther("0.01"));
  assert.ok((await contract.blockedIntents(hash)) > 0n);
});

await test("agent private check: wrong payee / expired / over limit", async () => {
  assert.equal(checkIntent(mandate, { payee: await other.getAddress(), amountWei: 1n, releasedWei: 0n, now: 0 }).reason, "wrong_payee");
  assert.equal(checkIntent(mandate, { payee: mandate.payee, amountWei: 1n, releasedWei: 0n, now: expiry + 1 }).reason, "expired");
  assert.equal(checkIntent(mandate, { payee: mandate.payee, amountWei: ethers.parseEther("0.03"), releasedWei: 0n, now: 0 }).reason, "over_limit");
  assert.ok(checkIntent(mandate, { payee: mandate.payee, amountWei: 1n, releasedWei: 0n, now: 0 }).ok);
});

await test("owner refund returns remaining escrow, then mandate is closed", async () => {
  await assert.rejects(contract.connect(other).refund(0));
  await (await contract.connect(owner).refund(0)).wait();
  const m = await contract.getMandate(0);
  assert.ok(m.refunded);
  await assert.rejects(contract.connect(agent).proposePayment(...reveal(ethers.parseEther("0.001"))));
});

console.log(`\n${passed} tests passed`);
