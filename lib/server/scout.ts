import type { SerializedSession } from "@altananetwork/sdk";
import { usdc } from "@/lib/config";
import type { CheckInput, Depth, InsiderSnapshot, PaidCall, Pusher, Report, SocialSignals, TabCharge } from "@/lib/types";
import { compareInsiders, insiderSnapshot } from "./insiders";
import { insideShare, serialShare, whoIsPushing } from "./pushers";
import { accountHealth } from "./xhealth";
import { withClusters } from "./clusters";
import { openTab, TabError } from "./agent";
import { chargeTab, refundTab } from "./tab";
import { agentPayer, directPayer, type Payer } from "./pay";
import { postsTagging, socialSignals } from "./social";
import { chainSignals } from "./onchain";
import { judge } from "./verdict";
import { mockReport } from "./mock";

export const isMock = () => process.env.MOCK !== "0";
/** Demo tabs are made by "Try the demo": sample data, never charged, in any mode. */
export const DEMO_KEY = "0x04";
export const isDemo = (s?: { publicKey: string } | null) => !!s && s.publicKey === DEMO_KEY;
export const payMode = (): "tab" | "direct" => (process.env.PAY_MODE === "direct" ? "direct" : "tab");
/** A deep check: two X searches plus a day of onchain transfers. */
export const checkPrice = () => usdc(process.env.CHECK_PRICE || "0.05");
/** A scan: one X search, enough to notice that something moved. */
export const scanPrice = () => usdc(process.env.SCAN_PRICE || "0.01");
export const priceOf = (depth: Depth) => (depth === "scan" ? scanPrice() : checkPrice());
/**
 * How long a check may spend on X data, counted from the start of the check.
 * The routes stop at 180 seconds; this leaves time to score, and to send the
 * charge back if nothing came in.
 */
const X_BUDGET_MS = () => Number(process.env.X_BUDGET_MS || 140_000);

/** Resolves to null once the deadline passes, so one slow source cannot hang the check. */
function within<T>(p: Promise<T>, ms: number, label: string): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => (console.error(`${label} timed out after ${ms}ms`), resolve(null)), Math.max(ms, 1));
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), console.error(`${label} failed`, e), resolve(null)));
  });
}

/**
 * One check. In tab mode: charge the user's Altana tab first (the onchain cap
 * decides if the agent may), then buy the data, then score it. If no data
 * came back at all, the charge is refunded.
 */
export async function runCheck(
  input: CheckInput,
  stored: SerializedSession | undefined,
  depth: Depth = "deep",
  previousInsiders?: InsiderSnapshot | null,
): Promise<Report> {
  const subject = [input.handle && `@${input.handle}`, input.contract].filter(Boolean).join(" / ");
  if (!subject) throw new TabError("Give an X handle, a Celo token contract, or both.");
  // A scan only reads X. A watch with no handle has nothing to scan, so it goes deep
  if (depth === "scan" && !input.handle) depth = "deep";
  if (isMock() || isDemo(stored)) return mockReport(subject, stored?.walletAddress, depth, input, previousInsiders);
  if (!stored) throw new TabError("Open a tab first.");
  const started = Date.now();
  const xLeft = () => X_BUDGET_MS() - (Date.now() - started);

  const session = openTab(stored);
  const mode = payMode();
  const paidCalls: PaidCall[] = [];
  let charge: TabCharge | undefined;
  let pay: Payer;

  if (mode === "tab") {
    charge = await chargeTab(session, priceOf(depth));
    pay = agentPayer(paidCalls);
  } else {
    pay = directPayer(session, paidCalls);
  }

  // The same paid request asked twice in one check is bought once
  const bought = new Map<string, Promise<unknown>>();
  const paid = pay;
  pay = (service, path, body, max) => {
    const key = `${path} ${JSON.stringify(body)}`;
    if (!bought.has(key)) bought.set(key, paid(service, path, body, max).catch((e) => { bought.delete(key); throw e; }));
    return bought.get(key)!;
  };

  const chainName = input.chain ?? "celo";
  const [x, chain, insiders, xhealth] = await Promise.all([
    // X: the posts, the signals they add up to, and who wrote them
    input.handle
      ? within(
          postsTagging(input.handle, pay, depth === "deep").then(async ({ posts, source }) => ({ social: { ...socialSignals(posts), source }, pushers: await whoIsPushing(subject, posts, input.handle) })),
          xLeft(),
          "x",
        )
      : Promise.resolve(undefined),
    // A day of transfers, paid, Celo only, deep checks only
    input.contract && depth === "deep" && chainName === "celo"
      ? chainSignals(input.contract, pay).catch((e) => (console.error("chain failed", e), null))
      : Promise.resolve(undefined),
    // Holders and insiders: free from the explorer, so every run gets it
    input.contract
      ? insiderSnapshot(chainName, input.contract)
          .then((snap) => compareInsiders(previousInsiders, snap))
          // Linked wallets on deep checks only, inside their own time limit
          .then((sig) => (depth === "deep" ? withClusters(sig, previousInsiders) : sig))
          .catch((e) => (console.error("insiders failed", e), null))
      : Promise.resolve(undefined),
    // The project's own X account: posts on every run, history and followers on deep checks
    input.handle
      ? within(accountHealth(input.handle, pay, depth === "deep"), xLeft(), "x health")
      : Promise.resolve(undefined),
  ]);
  const social: SocialSignals | null | undefined = x === undefined ? undefined : x?.social ?? null;
  const pushers: Pusher[] | undefined = x?.pushers;

  const nothing = (input.handle ? x === null && !xhealth : true) && (input.contract ? chain == null && insiders == null : true);
  if (nothing) {
    if (charge) charge.refundTx = await refundTab(session.walletAddress, BigInt(charge.amount));
    throw new TabError(
      charge?.refundTx ? "The data sources failed, so the charge was sent back. Try again shortly." : "The data sources failed. Try again shortly.",
      502,
    );
  }

  const { score, verdict, reasons } = judge(social, chain, {
    insiders,
    serial: pushers && social ? serialShare(pushers, social.posts) : 0,
    inside: pushers && social ? insideShare(pushers, social.posts) : 0,
    xhealth,
  });
  return { subject, score, verdict, reasons, social, chain, pushers, insiders: insiders ?? undefined, xhealth, charge, paidCalls, mode, depth, at: new Date().toISOString() };
}
