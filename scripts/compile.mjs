import solc from "solc";
import { readFileSync, writeFileSync, mkdirSync } from "fs";

export function compile() {
  const source = readFileSync(new URL("../contracts/ConfidentialMandate.sol", import.meta.url), "utf8");
  const input = {
    language: "Solidity",
    sources: { "ConfidentialMandate.sol": { content: source } },
    settings: { optimizer: { enabled: true, runs: 200 }, outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join("\n"));
  const c = out.contracts["ConfidentialMandate.sol"].ConfidentialMandate;
  return { abi: c.abi, bytecode: "0x" + c.evm.bytecode.object };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { abi, bytecode } = compile();
  mkdirSync(new URL("../output/", import.meta.url), { recursive: true });
  writeFileSync(new URL("../output/ConfidentialMandate.json", import.meta.url), JSON.stringify({ abi, bytecode }, null, 2));
  console.log(`compiled ok, bytecode ${(bytecode.length - 2) / 2} bytes, ${abi.length} ABI entries`);
}
