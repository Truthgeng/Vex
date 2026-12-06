import { erc20Abi, formatEther, formatUnits, parseAbi } from "viem";
import { TAB_TOKEN } from "../config";
import { keyHashForSessionOrKey } from "@altananetwork/sdk";
import { publicClient, sessionSigner } from "./agent";

/** Altana's KeyStore controller on Celo mainnet (from the SDK's CELO config). */
const KEYSTORE_CONTROLLER = "0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6" as const;
const abi = parseAbi(["function getRegistrationFeeInWei() view returns (uint256)"]);
/** Altana's KeyStore on Celo mainnet: which keys a wallet has registered. */
const KEYSTORE = "0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c" as const;
const keysAbi = parseAbi(["function getKeys(address user) view returns (bytes32[])"]);

/**
 * The one-time fee Altana's KeyStore takes, in CELO, when a wallet first
 * registers a key. It is set in USD and priced through an oracle, so the CELO
 * amount moves with the CELO price. The SDK sends 10% over the quote.
 */
export async function setupFeeWei(): Promise<bigint> {
  const fee = await publicClient().readContract({ address: KEYSTORE_CONTROLLER, abi, functionName: "getRegistrationFeeInWei" });
  return (fee * 110n) / 100n;
}

/** What a wallet holds on Celo, and whether it covers the first tab's setup. */
export async function walletFunds(address: `0x${string}`) {
  const pc = publicClient();
  const [celo, usdt, fee, keys] = await Promise.all([
    pc.getBalance({ address }),
    pc.readContract({ address: TAB_TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
    setupFeeWei(),
    pc.readContract({ address: KEYSTORE, abi: keysAbi, functionName: "getKeys", args: [address] }),
  ]);
  const registered = keys.length;
  // Vex's key already in this wallet's KeyStore: a new tab costs no setup fee at all
  const vexKey = keyHashForSessionOrKey(sessionSigner().publicKey).toLowerCase();
  const need = keys.some((k) => k.toLowerCase() === vexKey) ? 0n : fee * (registered ? 1n : 2n);
  return {
    address,
    celo: formatEther(celo),
    usdt: formatUnits(usdt, 6),
    setupFeeCelo: formatEther(fee),
    // A new wallet's first tab registers two keys (its passkey and Vex's session key), so it pays twice
    // Keys already in Altana's KeyStore; 0 means the wallet's own key is not written yet
    keys: registered,
    // A new wallet's first tab registers two keys (its passkey and Vex's session key); after that, one
    firstTabCelo: formatEther(need),
    coversFirstTab: need === 0n || celo >= need + 10n ** 17n,
  };
}
