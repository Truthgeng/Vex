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
import { gatewaySlow, markGatewaySlow } from "./store";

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
 * The routes stop at 90 seconds; this leaves time to score, and to send the
 * charge back if nothing came in.
 */
const X_BUDGET_MS = () => Number(process.env.X_BUDGET_MS || 45_000);

/** Resolves to null once the deadline passes, so one slow source cannot hang the check. */
function within<T>(p: Promise<T>, ms: number, label: string, onTimeout?: () => void): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => (console.error(`${label} timed out after ${ms}ms`), onTimeout?.(), resolve(null)), Math.max(ms, 1));
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), console.error(`${label} failed`, e), resolve(null)));
  });
}

/**
 * One check. In tab mode: charge the user's Altana tab first (the onchain cap
 * decides if the agent may), then buy the data, then score it. If no data
 * came back at all, the charge is refunded.
 */
/** The paused message, shown where the X findings would be. */
export const X_PAUSED = "X data is paused: buy's payment gateway is backed up, so Vex is not paying into it for now. Holder checks are live.";
/** A slow or busy answer from the gateway. */
const gatewayTrouble = (e: unknown) => /verify_busy|aborted due to timeout|TimeoutError/i.test(String((e as Error)?.message ?? e) + String((e as Error)?.name ?? ""));

export async function runCheck(
  input: CheckInput,
  stored: SerializedSession | undefined,
  depth: Depth = "deep",
  previousInsiders?: InsiderSnapshot | null,
  previousX?: Pick<Report, "social" | "xhealth" | "pushers" | "at" | "xFrom"> | null,
): Promise<Report> {
  const subject = [input.handle && `@${input.handle}`, input.contract].filter(Boolean).join(" / ");
  if (!subject) throw new TabError("Give an X handle, a Celo token contract, or both.");
  // A scan only reads X. A watch with no handle has nothing to scan, so it goes deep
  if (depth === "scan" && !input.handle) depth = "deep";
  if (isMock() || isDemo(stored)) return mockReport(subject, stored?.walletAddress, depth, input, previousInsiders);
  if (!stored) throw new TabError("Open a tab first.");
  const started = Date.now();
  const xLeft = () => X_BUDGET_MS() - (Date.now() - started);

  // While buy's gateway is backed up, skip everything paid. A check with only an
  // X handle has nothing left to read, so it stops here, before any charge.
  const slow = !!(await gatewaySlow());
  if (slow && !input.contract) {
    throw new TabError("X data is paused: buy's payment gateway is backed up. Add the token contract to check holders now, or try again in 15 minutes. You were not charged.", 503);
  }
  const session = openTab(stored);
  const mode = payMode();
  // With no paid data to buy, charge the scan price, not the deep price
  const price = slow && priceOf(depth) > scanPrice() ? scanPrice() : priceOf(depth);
  let trouble = slow;
  const trip = () => {
    if (!trouble) void markGatewaySlow();
    trouble = true;
  };
  const paidCalls: PaidCall[] = [];
  let charge: TabCharge | undefined;
  let pay: Payer;

  if (mode === "tab") {
    charge = await chargeTab(session, price);
    pay = agentPayer(paidCalls);
  } else {
    pay = directPayer(session, paidCalls);
  }

  // The same paid request asked twice in one check is bought once
  const bought = new Map<string, Promise<unknown>>();
  const paid = pay;
  pay = (service, path, body, max) => {
    const key = `${path} ${JSON.stringify(body)}`;
    if (trouble) return Promise.reject(new Error("skipped: buy's gateway is backed up"));
    if (!bought.has(key)) bought.set(key, paid(service, path, body, max).catch((e) => { bought.delete(key); if (gatewayTrouble(e)) trip(); throw e; }));
    return bought.get(key)!;
  };

  const chainName = input.chain ?? "celo";
  const [x, chain, insiders, xhealth] = await Promise.all([
    // X: the posts, the signals they add up to, and who wrote them
    input.handle && !slow
      ? within(
          postsTagging(input.handle, pay, depth === "deep").then(async ({ posts, source }) => ({ social: { ...socialSignals(posts), source }, pushers: await whoIsPushing(subject, posts, input.handle) })),
          xLeft(),
          "x",
          trip,
        )
      : Promise.resolve(undefined),
    // A day of transfers, paid, Celo only, deep checks only
    input.contract && depth === "deep" && chainName === "celo" && !slow
      ? within(chainSignals(input.contract, pay), xLeft(), "chain", trip)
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
    input.handle && !slow
      ? within(accountHealth(input.handle, pay, depth === "deep"), xLeft(), "x health", trip)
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

  // The paid half failed: keep the scan price, send the rest back
  if (trouble && charge && mode === "tab" && BigInt(charge.amount) > scanPrice()) {
    const back = BigInt(charge.amount) - scanPrice();
    const tx = await refundTab(session.walletAddress, back);
    if (tx) charge = { ...charge, amount: scanPrice().toString(), refundTx: tx };
  }

  const { score, verdict, reasons } = judge(social, chain, {
    insiders,
    serial: pushers && social ? serialShare(pushers, social.posts) : 0,
    inside: pushers && social ? insideShare(pushers, social.posts) : 0,
    xhealth,
  });
  const report: Report = { subject, score, verdict, reasons, social, chain, pushers, insiders: insiders ?? undefined, xhealth, charge, paidCalls, mode, depth, at: new Date().toISOString() };
  if (trouble && input.handle && !social && !xhealth) {
    report.xPaused = X_PAUSED;
    // Show the last X findings, dated, but score only what came in today
    if (previousX && (previousX.social || previousX.xhealth)) {
      report.social = previousX.social;
      report.xhealth = previousX.xhealth;
      report.pushers = previousX.pushers;
      report.xFrom = previousX.xFrom ?? previousX.at;
    }
  }
  return report;
}
