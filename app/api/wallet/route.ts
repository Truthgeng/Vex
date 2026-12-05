import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { walletFunds } from "@/lib/server/fees";

export const dynamic = "force-dynamic";

/** GET ?address=0x…: a wallet's CELO and USDT on Celo, and Altana's one-time setup fee. Public data only. */
export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get("address") ?? "";
  if (!isAddress(address)) return NextResponse.json({ error: "Give a wallet address." }, { status: 400 });
  try {
    return NextResponse.json(await walletFunds(address));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message.split("\n")[0] }, { status: 500 });
  }
}
