// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title ConfidentialMandate
/// @notice Escrow for AI-agent payments where the mandate (payee, total limit,
/// expiry) is stored ONLY as salted hash commitments. The chain never sees
/// the payee, the limit, or the expiry while the mandate is at rest, and a
/// blocked (over-limit / wrong-payee / expired) attempt is recorded only as
/// an opaque intent hash — the limit is never revealed by a blocked attempt.
///
/// Privacy model (honest scope):
/// - At rest: only commitments + escrowed balance + counters are public.
/// - Blocked attempt: only keccak256(amount, payee, nonce) is recorded.
///   The owner can later verify a reveal against that hash; nobody else
///   learns the amount, payee, or limit from it.
/// - Successful payment: the payee/limit/expiry are revealed in that one
///   transaction's calldata so the contract can verify them against the
///   commitments. This is the same boundary as public-chain settlement:
///   a payment that lands on a public chain is visible. In production the
///   release leg is meant to execute as a NEAR Confidential Intent
///   (private shard), where even the settlement details stay shielded;
///   this contract is the BNB Chain escrow/commitment layer of that flow.
contract ConfidentialMandate {
    struct Mandate {
        address owner;
        address agent;
        bytes32 payeeCommitment;  // keccak256(abi.encode(payee, payeeSalt))
        bytes32 limitCommitment;  // keccak256(abi.encode(limit, limitSalt))
        bytes32 expiryCommitment; // keccak256(abi.encode(expiry, expirySalt))
        uint256 escrowed;         // total funded
        uint256 released;         // total paid out so far
        uint256 releasedCount;
        uint256 blockedCount;
        bool refunded;
    }

    Mandate[] public mandates;
    /// intentHash => block timestamp of the blocked attempt (0 = none)
    mapping(bytes32 => uint256) public blockedIntents;

    event MandateCreated(uint256 indexed id, address indexed owner, address indexed agent, uint256 escrowed);
    event PaymentReleased(uint256 indexed id, uint256 amount, uint256 releasedTotal);
    event PaymentBlocked(uint256 indexed id, bytes32 indexed intentHash);
    event Refunded(uint256 indexed id, uint256 amount);

    error NotAgent();
    error NotOwner();
    error BadReveal();
    error OverLimit();
    error Expired();
    error AlreadyRefunded();
    error ZeroAmount();
    error TransferFailed();

    /// @notice Create a mandate and escrow native currency (tBNB on BSC testnet).
    /// Only commitments go on-chain; keep salts private with the owner/agent.
    function createMandate(
        address agent,
        bytes32 payeeCommitment,
        bytes32 limitCommitment,
        bytes32 expiryCommitment
    ) external payable returns (uint256 id) {
        if (msg.value == 0) revert ZeroAmount();
        id = mandates.length;
        mandates.push(Mandate({
            owner: msg.sender,
            agent: agent,
            payeeCommitment: payeeCommitment,
            limitCommitment: limitCommitment,
            expiryCommitment: expiryCommitment,
            escrowed: msg.value,
            released: 0,
            releasedCount: 0,
            blockedCount: 0,
            refunded: false
        }));
        emit MandateCreated(id, msg.sender, agent, msg.value);
    }

    /// @notice Agent proposes a payment. The agent first checks the private
    /// mandate off-chain; if it does not fit, the agent records only an
    /// intent hash via recordBlocked() and never reveals the limit.
    /// If it fits, the agent reveals payee/limit/expiry + salts here and the
    /// contract verifies them against the commitments before paying.
    function proposePayment(
        uint256 id,
        address payee,
        bytes32 payeeSalt,
        uint256 limit,
        bytes32 limitSalt,
        uint256 expiry,
        bytes32 expirySalt,
        uint256 amount
    ) external {
        Mandate storage m = mandates[id];
        if (msg.sender != m.agent) revert NotAgent();
        if (m.refunded) revert AlreadyRefunded();
        if (amount == 0) revert ZeroAmount();
        if (keccak256(abi.encode(payee, payeeSalt)) != m.payeeCommitment) revert BadReveal();
        if (keccak256(abi.encode(limit, limitSalt)) != m.limitCommitment) revert BadReveal();
        if (keccak256(abi.encode(expiry, expirySalt)) != m.expiryCommitment) revert BadReveal();
        if (block.timestamp > expiry) revert Expired();
        if (m.released + amount > limit) revert OverLimit();
        if (m.released + amount > m.escrowed) revert OverLimit();

        m.released += amount;
        m.releasedCount += 1;
        (bool ok, ) = payee.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit PaymentReleased(id, amount, m.released);
    }

    /// @notice Record a blocked attempt without revealing amount/payee/limit.
    /// intentHash = keccak256(abi.encode(amount, payee, nonce)); the owner
    /// can verify a later reveal, the public learns nothing but "blocked".
    function recordBlocked(uint256 id, bytes32 intentHash) external {
        Mandate storage m = mandates[id];
        if (msg.sender != m.agent) revert NotAgent();
        if (m.refunded) revert AlreadyRefunded();
        blockedIntents[intentHash] = block.timestamp;
        m.blockedCount += 1;
        emit PaymentBlocked(id, intentHash);
    }

    /// @notice Owner reclaims whatever escrow remains.
    function refund(uint256 id) external {
        Mandate storage m = mandates[id];
        if (msg.sender != m.owner) revert NotOwner();
        if (m.refunded) revert AlreadyRefunded();
        m.refunded = true;
        uint256 remaining = m.escrowed - m.released;
        if (remaining > 0) {
            (bool ok, ) = m.owner.call{value: remaining}("");
            if (!ok) revert TransferFailed();
        }
        emit Refunded(id, remaining);
    }

    function mandateCount() external view returns (uint256) {
        return mandates.length;
    }

    /// @notice Public view: commitments + counters only. No payee/limit/expiry.
    function getMandate(uint256 id) external view returns (Mandate memory) {
        return mandates[id];
    }
}
