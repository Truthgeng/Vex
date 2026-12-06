import type { ChainSignals, InsiderSignals, SocialSignals, Verdict, XHealth, WalletCluster } from "@/lib/types";

/**
 * Fixed rules, so the same project always gets the same score. Starts at 100
 * and takes points off for each farming sign. Each rule says why in plain words.
 */
/** Likes per 1,000 followers below which an audience barely engages, by account size. */
export const lowEngagement = (followers: number) => (followers >= 100_000 ? 0.1 : followers >= 20_000 ? 0.5 : 1);

const pct1 = (n: number) => `${n >= 0.1 ? Math.round(n * 100) : Math.round(n * 1000) / 10}%`;

/** One plain sentence about a linked-wallet group. The deployer is named apart, never counted as a "top wallet". */
export function clusterLine(c: WalletCluster): string {
  const others = c.includesDeployer ? c.wallets.length - 1 : c.wallets.length;
  const who = others === 1 ? "A top wallet" : `${others} top wallets`;
  const verb = others === 1 ? "was" : "were";
  const tail = c.includesDeployer ? `With the deployer they hold ${pct1(c.share)} of supply.` : `Together they hold ${pct1(c.share)} of supply.`;
  if (c.how === "funded by the deployer") return `${who} ${verb} funded by the deployer. ${tail}`;
  if (c.how === "tokens from the deployer") return `${who} got ${others === 1 ? "its" : "their"} first tokens straight from the deployer. ${tail}`;
  return `${who} ${verb} funded by the same address ${c.via.slice(0, 6)}…${c.via.slice(-4)}. ${tail}`;
}

export function judge(
  social: SocialSignals | null | undefined,
  chain: ChainSignals | null | undefined,
  extra: { insiders?: InsiderSignals | null; serial?: number; inside?: number; xhealth?: XHealth | null } = {},
) {
  const reasons: string[] = [];
  let score = 100;
  let evidence = 0;
  const hit = (points: number, why: string) => {
    score -= points;
    reasons.push(why);
  };
  const pct = (n: number) => `${Math.round(n * 100)}%`;

  const fromReplies = social?.source === "replies";
  const where = fromReplies ? "the replies under its latest posts" : "the posts tagging it";
  if (social && social.posts >= 5) {
    evidence++;
    if (social.topThreeShare > 0.5) hit(20, `3 accounts wrote ${pct(social.topThreeShare)} of ${where}.`);
    if (social.copyPasteShare > 0.25) hit(20, `${pct(social.copyPasteShare)} of posts repeat the same text.`);
    if (social.tinyAccountShare > 0.6) hit(15, `${pct(social.tinyAccountShare)} of ${fromReplies ? "replying" : "posting"} accounts have under 100 followers.`);
    if (social.newAccountShare > 0.4) hit(15, `${pct(social.newAccountShare)} of ${fromReplies ? "replying" : "posting"} accounts are under 90 days old.`);
    if (social.accounts / social.posts > 0.7) reasons.push(`${social.accounts} different accounts across ${social.posts} posts, which looks organic.`);
  } else if (social) {
    reasons.push(fromReplies
      ? social.posts === 0 ? "Couldn't read any replies under its latest posts today, so there is nothing to judge on who is pushing it." : `Only ${social.posts} replies under its latest posts, too few to judge.`
      : social.posts === 0 ? "No posts tagged it in the last 7 days." : `Only ${social.posts} posts tagged it in 7 days, too few to judge.`);
  }
  if (fromReplies) reasons.push("X search is down at the data provider, so Vex read the replies under the project's latest posts instead.");

  if (chain && chain.transfers >= 20) {
    evidence++;
    if (chain.backAndForthShare > 0.3) hit(20, `${pct(chain.backAndForthShare)} of transfers go back and forth between the same wallets.`);
    if (chain.topTenShare > 0.8) hit(10, `10 wallets touch ${pct(chain.topTenShare)} of transfers (pools and routers can cause some of this).`);
    if (chain.wallets >= 100) reasons.push(`${chain.wallets} wallets moved the token in ${chain.hours}h.`);
  } else if (chain) {
    reasons.push(`Only ${chain.transfers} transfers in ${chain.hours}h, too few to judge.`);
  }

  if (social && social.posts >= 5 && (extra.serial ?? 0) >= 0.3) {
    hit(15, `${pct(extra.serial!)} of posts come from accounts that pushed 3 or more other watched projects this month.`);
  }

  if (social && social.posts >= 5 && (extra.inside ?? 0) >= 0.4) {
    hit(10, `${pct(extra.inside!)} of posts come from the project's own or team accounts, not independent ones.`);
  }

  const xh = extra.xhealth;
  if (xh) {
    if (xh.usernameChanges !== undefined) {
      evidence++;
      // A rename is only a warning when it is recent; old rebrands are normal for established projects
      const last = xh.lastUsernameChange ? Date.parse(xh.lastUsernameChange) : NaN;
      const recent = !Number.isNaN(last) && Date.now() - last < 365 * 86_400_000;
      const when = Number.isNaN(last) ? "" : `, last on ${new Date(last).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
      if (xh.usernameChanges >= 2 && recent) hit(15, `@${xh.handle} has changed its username ${xh.usernameChanges} times${when}, a common sign of a recycled account.`);
      else if (xh.usernameChanges >= 1) reasons.push(`@${xh.handle} has changed its username ${xh.usernameChanges === 1 ? "once" : `${xh.usernameChanges} times`}${when}${recent ? "" : Number.isNaN(last) ? "" : ", not recently"}.`);
    }
    const fs = xh.followerSample;
    if (fs && fs.size >= 10) {
      evidence++;
      const sus = fs.suspicious / fs.size;
      if (sus >= 0.5) hit(15, `${pct(sus)} of a sample of its followers look bought: tiny, brand new, no picture or no posts.`);
      else if (sus <= 0.15) reasons.push(`Its followers look real: only ${pct(sus)} of a sample look bought.`);
    }
    const ps = xh.posts;
    if (ps && xh.followers && xh.followers >= 5000 && ps.likesPerThousandFollowers !== undefined) {
      evidence++;
      // Engagement falls as accounts grow, so the bar drops for big ones
      if (ps.likesPerThousandFollowers < lowEngagement(xh.followers)) hit(10, `${xh.followers.toLocaleString("en-US")} followers but about ${ps.avgLikes} likes a post, so the audience barely engages.`);
    }
  }

  const ins = extra.insiders;
  // Linked wallets: several top holders that look like one owner
  for (const c of (ins?.clusters ?? []).slice(0, 2)) {
    const line = clusterLine(c);
    if (c.share >= 0.1 || (c.includesDeployer && c.share >= 0.03)) hit(c.includesDeployer ? 20 : 15, `${line} So the real insider share is bigger than it looks.`);
    else reasons.push(line);
  }
  if (ins) {
    evidence++;
    // Selling by insiders is the strongest single sign, so it costs the most
    if (ins.sold) hit(30, ins.moves.filter((m) => m.includes("cut")).join(" "));
    if (ins.snapshot.topTenShare > 0.5) hit(10, `The 10 biggest wallets hold ${pct(ins.snapshot.topTenShare)} of supply (pools and lockers left out).`);
    else reasons.push(`The 10 biggest wallets hold ${pct(ins.snapshot.topTenShare)} of supply, pools and lockers left out.`);
    for (const m of ins.moves.filter((m) => !m.includes("cut"))) reasons.push(m);
  }

  score = Math.max(0, score);
  const verdict: Verdict = evidence === 0 ? "not enough data" : score >= 70 ? "looks real" : score >= 45 ? "mixed" : "looks farmed";
  return { score: evidence ? score : 0, verdict, reasons };
}
