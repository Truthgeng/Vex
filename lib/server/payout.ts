import { createWalletClient, formatEther, getAddress, http, isAddress, parseEther, type Hex } from "viem";
import { celo } from "viem/chains";
import { agentAccount, publicClient } from "./agent";
import { getRecord as get, setRecord as set } from "./store";

/**
 * One owner-approved CELO transfer out of the agent wallet. The recipient,
 * amount and a one-time id are set as server env vars by the owner, so a
 * visitor can't choose any of them, and each id sends at most once.
 * A plain transfer, with no attribution suffix: extra calldata could hit a
 * smart wallet's fallback and revert.
 */
export async function ownerPayout() {
  const to = process.env.AGENT_SEND_TO ?? "";
  const amount = process.env.AGENT_SEND_CELO ?? "";
  const id = process.env.AGENT_SEND_ID ?? "";
  if (!isAddress(to) || !/^\d+(\.\d+)?$/.test(amount) || !id) return { error: "No payout is set up." };

  const key = `payout:${id}`;
  const done = await get<{ tx: Hex; to: string; amount: string }>(key);
  if (done) return { already: true, ...done };

  const value = parseEther(amount);
  const from = agentAccount().address;
  const balance = await publicClient().getBalance({ address: from });
  if (balance < value + parseEther("0.05")) return { error: `The agent holds ${formatEther(balance)} CELO, not enough to send ${amount} and keep gas.` };

  // Claim the id before sending, so two calls at once can't both send
  await set(key, { tx: "0x" as Hex, to, amount, pending: true });
  const wallet = createWalletClient({ account: agentAccount(), chain: celo, transport: http(process.env.CELO_RPC_URL) });
  const tx = await wallet.sendTransaction({ to: getAddress(to), value });
  const receipt = await publicClient().waitForTransactionReceipt({ hash: tx, timeout: 50_000 });
  const record = { tx, to: getAddress(to), amount, status: receipt.status };
  await set(key, record);
  return record;
}
