import { NextResponse } from "next/server";
import { insiderSnapshot } from "@/lib/server/insiders";
import { fundingTrail, linkedWallets } from "@/lib/server/clusters";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const CONTRACT = /^0x[0-9a-fA-F]{40}$/;

/**
 * Who holds a token: deployer, top wallets, biggest contracts. Public and
 * free (it reads the public explorer and spends nothing), so it needs no tab.
 * GET /api/holders?chain=celo&contract=0x...   add &linked=1 for linked-wallet groups
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const contract = url.searchParams.get("contract") ?? "";
  const chain = url.searchParams.get("chain") ?? "celo";
  if (!CONTRACT.test(contract)) return NextResponse.json({ error: "Give a token contract address." }, { status: 400 });
  if (chain !== "celo" && chain !== "ethereum") return NextResponse.json({ error: "Chain must be celo or ethereum." }, { status: 400 });
  try {
    const snap = await insiderSnapshot(chain, contract);
    const linked = url.searchParams.get("linked") === "1" ? await linkedWallets(chain, snap).catch((e) => ({ error: String(e) })) : undefined;
    const trail = url.searchParams.get("trail") === "1" ? await fundingTrail(chain, snap) : undefined;
    return NextResponse.json(linked || trail ? { ...snap, linked, trail } : snap, { headers: { "cache-control": "s-maxage=300" } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Couldn't read holders." }, { status: 502 });
  }
}
