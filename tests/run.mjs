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

// ---- Property / invariant tests (executable form of WHITEPAPER.md §6) ----

await test("property: 200 randomised ops never break R <= min(L, E), funds conserved", async () => {
  // Deterministic PRNG (mulberry32) so failures reproduce exactly.
  let seed = 0xC0FFEE;
  const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  const L = ethers.parseEther("0.02"), E = ethers.parseEther("0.05");
  const m2 = makeMandate({ payee: await payee.getAddress(), limitWei: L, expiry });
  await (await contract.connect(owner).createMandate(
    await agent.getAddress(), m2.commitments.payee, m2.commitments.limit,
    m2.commitments.expiry, { value: E })).wait();
  const id = 1;
  const reveal2 = (amt, salt = m2.limitSalt) =>
    [id, m2.payee, m2.payeeSalt, m2.limitWei, salt, m2.expiry, m2.expirySalt, amt];
  const payeeBal = async () => BigInt(await provider.send("eth_getBalance", [await payee.getAddress(), "latest"]));
  const bal0 = await payeeBal();

  const mustRevert = async (label, fn) => {
    try { const tx = await fn(); await tx.wait(); }
    catch { return; }
    throw new Error("expected revert but succeeded: " + label);
  };
  let expectedReleased = 0n, expectedBlocked = 0n, releases = 0;
  for (let i = 0; i < 200; i++) {
    const amt = ethers.parseEther((Math.floor(rnd() * 7) / 1000).toFixed(3)); // 0 .. 0.006, so many releases land before L binds
    const op = Math.floor(rnd() * 5);
    if (op === 0) { // agent, correct reveal: succeeds iff within cumulative limit
      const shouldPass = amt > 0n && expectedReleased + amt <= L && expectedReleased + amt <= E;
      if (shouldPass) { await (await contract.connect(agent).proposePayment(...reveal2(amt))).wait(); expectedReleased += amt; releases++; }
      else await mustRevert(`op0 i=${i} amt=${amt} R=${expectedReleased}`, () => contract.connect(agent).proposePayment(...reveal2(amt)));
    } else if (op === 1) { // agent, wrong salt: never succeeds
      await mustRevert(`op1 i=${i} amt=${amt}`, () => contract.connect(agent).proposePayment(...reveal2(amt, ethers.hexlify(ethers.randomBytes(32)))));
    } else if (op === 2) { // non-agent: never succeeds
      await mustRevert(`op2 i=${i} amt=${amt}`, () => contract.connect(other).proposePayment(...reveal2(amt)));
    } else if (op === 3) { // agent records blocked intent hash: moves no funds
      const h = intentHash(amt, await other.getAddress(), ethers.hexlify(ethers.randomBytes(32)));
      await (await contract.connect(agent).recordBlocked(id, h)).wait(); expectedBlocked += 1n;
    } else { // non-owner refund / non-agent block record: never succeeds
      await mustRevert(`op4refund i=${i}`, () => contract.connect(other).refund(id));
      await mustRevert(`op4block i=${i}`, () => contract.connect(other).recordBlocked(id, ethers.ZeroHash));
    }
    const m = await contract.getMandate(id);
    assert.equal(m.released, expectedReleased, `op ${i}: released mismatch`);
    assert.ok(m.released <= L && m.released <= E, `op ${i}: invariant R <= min(L,E) broken`);
    assert.equal(m.blockedCount, expectedBlocked, `op ${i}: blockedCount mismatch`);
    assert.equal((await payeeBal()) - bal0, expectedReleased, `op ${i}: payee receipts != R`);
  }
  assert.ok(releases > 0, "property run released nothing — sequence degenerate");

  // Refund returns exactly E - R (funds conservation), then mandate is closed.
  const ownerBal = async () => BigInt(await provider.send("eth_getBalance", [await owner.getAddress(), "latest"]));
  const before = await ownerBal();
  const tx = await contract.connect(owner).refund(id);
  const rcpt = await tx.wait();
  const gas = rcpt.gasUsed * rcpt.gasPrice;
  assert.equal((await ownerBal()) - before + gas, E - expectedReleased, "refund != E - R");
  await mustRevert("post-refund propose", () => contract.connect(agent).proposePayment(...reveal2(1n)));
  await mustRevert("double refund", () => contract.connect(owner).refund(id));
  console.log(`   (200 ops: ${releases} releases, ${expectedBlocked} blocked records, R=${ethers.formatEther(expectedReleased)} of L=0.02)`);
});

await test("commitments: same limit, different salts -> unrelated; dictionary without salt fails", async () => {
  const a = makeMandate({ payee: mandate.payee, limitWei: mandate.limitWei, expiry });
  const b = makeMandate({ payee: mandate.payee, limitWei: mandate.limitWei, expiry });
  assert.notEqual(a.commitments.limit, b.commitments.limit);
  assert.notEqual(a.commitments.payee, b.commitments.payee);
  // Attacker dictionary: every plausible limit, hashed unsalted / zero-salted.
  for (let milli = 1; milli <= 100; milli++) {
    const cand = ethers.parseEther((milli / 1000).toFixed(3));
    assert.notEqual(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [cand])), a.commitments.limit);
    assert.notEqual(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "bytes32"], [cand, ethers.ZeroHash])), a.commitments.limit);
  }
});

console.log(`\n${passed} tests passed`);
