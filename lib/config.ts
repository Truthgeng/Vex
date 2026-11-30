// Values both the browser and the server use. Nothing secret lives here.

/** The token a tab moves: Tether USD₮ on Celo mainnet (6 decimals). */
export const TAB_TOKEN = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" as const;
export const TOKEN = "USDT";
/** Circle USDC on Celo, kept for reading old balances. */
export const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" as const;
export const USDC_DECIMALS = 6;
export const CELO_CHAIN_ID = 42220;

/** Celo fee adapter for USDT, so the agent can pay gas in USDT and never needs CELO. */
export const TAB_FEE_CURRENCY = "0x0e2a3e05bc9a16f5292a6170456a710cb89c6f72" as const;
export const USDC_FEE_CURRENCY = "0x2F25deB3848C207fc8E0c34035B3Ba7fC157602B" as const;

/** Whole USD like "0.05" to 6-decimal USDC units. */
export function usdc(amount: string): bigint {
  const [whole, frac = ""] = amount.trim().split(".");
  return BigInt(whole || "0") * 1_000_000n + BigInt((frac + "000000").slice(0, 6));
}

/** 6-decimal USDC units to a short display string like "0.05". */
export function showUsdc(units: bigint | string): string {
  const n = BigInt(units);
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** The only call a tab allows: USDC transfer. Used for the session allowlist. */
export const TAB_CALLS = [{ to: TAB_TOKEN, signature: "transfer(address,uint256)" }] as const;
