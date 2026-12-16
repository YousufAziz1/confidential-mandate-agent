// Deploy to BSC testnet (chainId 97). Needs a faucet-funded testnet key.
//   1. Get free tBNB: https://www.bnbchain.org/en/testnet-faucet
//   2. PRIVATE_KEY=0x... node scripts/deploy-bsc-testnet.mjs
// The key is read from the environment only — never commit it, never paste
// it into chat. Testnet only; this script refuses mainnet chainIds.
import { ethers } from "ethers";
import { compile } from "./compile.mjs";

const RPC = process.env.BSC_TESTNET_RPC || "https://data-seed-prebsc-1-s1.binance.org:8545";
if (!process.env.PRIVATE_KEY) { console.error("Set PRIVATE_KEY (testnet key) in env first."); process.exit(1); }

const provider = new ethers.JsonRpcProvider(RPC);
const net = await provider.getNetwork();
if (net.chainId !== 97n) { console.error(`Refusing: chainId ${net.chainId}, expected BSC testnet 97.`); process.exit(1); }

const wallet = new ethers.Wallet(process.env.PRIVATE_KEY, provider);
console.log("deployer:", wallet.address, "balance:", ethers.formatEther(await provider.getBalance(wallet.address)), "tBNB");
const { abi, bytecode } = compile();
const contract = await new ethers.ContractFactory(abi, bytecode, wallet).deploy();
await contract.waitForDeployment();
const addr = await contract.getAddress();
console.log("ConfidentialMandate deployed:", addr);
console.log("Explorer: https://testnet.bscscan.com/address/" + addr);
