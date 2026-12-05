import { NextResponse } from "next/server";
import { ownerPayout } from "@/lib/server/payout";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Runs the one payout the owner set in the server env. See lib/server/payout.ts. */
export async function GET() {
  try {
    const r = await ownerPayout();
    return NextResponse.json(r, { status: "error" in r ? 400 : 200 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message.split("\n")[0] }, { status: 500 });
  }
}
