import { erc20Abi, formatUnits, parseAbi, parseEventLogs } from "viem";
import { CELO_USDC, USDC_FEE_CURRENCY } from "../config";
import { agentAccount, agentWalletClient, publicClient } from "./agent";
import { getIdentity, saveIdentity, type Identity } from "./store";

/** ERC-8004 Identity Registry on Celo mainnet. */
export const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" as const;

/** Tether USDT on Celo (6 decimals) and its fee adapter, so gas can be paid in USDT too. */
const CELO_USDT = "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e" as const;
const USDT_FEE_CURRENCY = "0x0e2a3e05bc9a16f5292a6170456a710cb89c6f72" as const;
const MIN_STABLE = 20_000n; // 0.02 in 6-decimal units, plenty for one registration
const MIN_CELO = 10n ** 16n;

const abi = parseAbi([
  "function register(string agentURI) returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

export const agentURI = (origin: string) => `${origin.replace(/\/$/, "")}/agent.json`;

/** What the agent wallet holds and whether it already has an identity. */
export async function identityStatus() {
  const address = agentAccount().address;
  const pc = publicClient();
  const [usdcUnits, usdtUnits, celoWei, owned, saved] = await Promise.all([
    pc.readContract({ address: CELO_USDC, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
    pc.readContract({ address: CELO_USDT, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
    pc.getBalance({ address }),
    pc.readContract({ address: REGISTRY, abi, functionName: "balanceOf", args: [address] }),
    getIdentity(),
  ]);
  return {
    agent: address,
    registry: REGISTRY,
    usdc: formatUnits(usdcUnits, 6),
    usdt: formatUnits(usdtUnits, 6),
    celo: formatUnits(celoWei, 18),
    registered: owned > 0n,
    identity: saved,
    gas: celoWei >= MIN_CELO ? "CELO" : usdcUnits >= MIN_STABLE ? "USDC" : usdtUnits >= MIN_STABLE ? "USDT" : null,
  };
}

/**
 * Mints the identity from the agent wallet, tagged with the attribution code.
 * Does nothing if the wallet already owns one, so running it twice is safe.
 */
export async function registerIdentity(origin: string): Promise<Identity | { skipped: string }> {
  const status = await identityStatus();
  if (status.registered) return { skipped: "This wallet already has an ERC-8004 identity." };
  if (!status.gas) throw new Error(`Agent wallet ${status.agent} has no gas. Send it about 1 USDT or USDC on Celo first.`);

  const uri = agentURI(process.env.PUBLIC_URL || origin);
  // Pay gas in CELO if the wallet has it, otherwise in USDC or USDT through its fee adapter
  const feeCurrency = status.gas === "USDC" ? USDC_FEE_CURRENCY : status.gas === "USDT" ? USDT_FEE_CURRENCY : undefined;
  const hash = await agentWalletClient().writeContract({
    address: REGISTRY,
    abi,
    functionName: "register",
    args: [uri],
    ...(feeCurrency ? { feeCurrency } : {}),
  });
  const receipt = await publicClient().waitForTransactionReceipt({ hash, timeout: 50_000 });
  if (receipt.status !== "success") throw new Error(`Registration reverted: https://celoscan.io/tx/${hash}`);
  const minted = parseEventLogs({ abi, eventName: "Transfer", logs: receipt.logs }).find(
    (l) => l.address.toLowerCase() === REGISTRY.toLowerCase() && BigInt(l.args.from) === 0n,
  );
  const identity: Identity = {
    agentId: minted ? minted.args.tokenId.toString() : "",
    tx: hash,
    at: new Date().toISOString(),
    uri,
  };
  await saveIdentity(identity);
  return identity;
}
