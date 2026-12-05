import { erc20Abi, formatEther, formatUnits, parseAbi } from "viem";
import { TAB_TOKEN } from "../config";
import { publicClient } from "./agent";

/** Altana's KeyStore controller on Celo mainnet (from the SDK's CELO config). */
const KEYSTORE_CONTROLLER = "0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6" as const;
const abi = parseAbi(["function getRegistrationFeeInWei() view returns (uint256)"]);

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
  const [celo, usdt, fee] = await Promise.all([
    pc.getBalance({ address }),
    pc.readContract({ address: TAB_TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
    setupFeeWei(),
  ]);
  return {
    address,
    celo: formatEther(celo),
    usdt: formatUnits(usdt, 6),
    setupFeeCelo: formatEther(fee),
    // A new wallet's first tab registers two keys (its passkey and Vex's session key), so it pays twice
    firstTabCelo: formatEther(fee * 2n),
    coversFirstTab: celo >= fee * 2n + 10n ** 17n,
  };
}
