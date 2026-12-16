import { ethers } from "ethers";

// Private mandate handling. The mandate (payee/limit/expiry + salts) lives
// only with the owner/agent off-chain. On-chain there are just commitments.

export function makeMandate({ payee, limitWei, expiry }) {
  const payeeSalt = ethers.hexlify(ethers.randomBytes(32));
  const limitSalt = ethers.hexlify(ethers.randomBytes(32));
  const expirySalt = ethers.hexlify(ethers.randomBytes(32));
  return {
    payee,
    limitWei: BigInt(limitWei),
    expiry: BigInt(expiry),
    payeeSalt,
    limitSalt,
    expirySalt,
    commitments: {
      payee: ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "bytes32"], [payee, payeeSalt])),
      limit: ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "bytes32"], [BigInt(limitWei), limitSalt])),
      expiry: ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "bytes32"], [BigInt(expiry), expirySalt])),
    },
  };
}

export function intentHash(amountWei, payee, nonce) {
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "address", "bytes32"], [BigInt(amountWei), payee, nonce])
  );
}

/// The agent's private check. Returns {ok} or {ok:false, reason} where the
/// reason is for the owner only — on-chain a block is just an intent hash.
export function checkIntent(mandate, { payee, amountWei, releasedWei, now }) {
  if (payee.toLowerCase() !== mandate.payee.toLowerCase()) return { ok: false, reason: "wrong_payee" };
  if (BigInt(now) > mandate.expiry) return { ok: false, reason: "expired" };
  if (BigInt(releasedWei) + BigInt(amountWei) > mandate.limitWei) return { ok: false, reason: "over_limit" };
  return { ok: true };
}
