import type { AccountKind, Post, Pusher } from "@/lib/types";
import { recallPromoters, rememberPromoters } from "./store";

const DAY = 86_400_000;
/** Posting about this many other watched projects in 30 days makes an account a serial promoter. */
export const SERIAL_AT = 3;

const ROLES = [
  "co-founder", "cofounder", "founder", "ceo", "cto", "coo", "cmo", "head of growth", "head of", "core contributor",
  "contributor", "core team", "developer", "dev", "engineer", "community manager", "moderator", "mod", "ambassador",
  "advisor", "intern", "marketing", "growth", "bd", "building", "builder", "team", "working at", "working on",
];
const OFFICIAL = /\b(official|labs?|hq|fdn|foundation|dao|team|news|support|intern|xyz|app|io|protocol|finance|fi|network)\b/;

/**
 * Tells the project's own accounts and its team apart from personal ones.
 * Official: a handle built on the project's handle (@vex_labs, @vexhq), or a
 * bio that says it is an official account of the project. Team: a bio that
 * names the project's handle next to a role (founder, dev, ambassador...).
 */
export function accountKind(author: string, bio: string | undefined, handle: string | undefined): { kind: AccountKind; role?: string } {
  if (!handle) return { kind: "personal" };
  const h = handle.toLowerCase().replace(/^@/, "");
  const a = author.toLowerCase();
  const b = (bio ?? "").toLowerCase();
  const stem = h.replace(/(_?(labs?|hq|xyz|app|io|official|fi|finance|protocol|network|dao|fdn))$/, "");
  const mentions = b.includes(`@${h}`) || (stem.length >= 4 && b.includes(`@${stem}`));
  if (stem.length >= 3 && a !== h && (a.startsWith(stem) || a.endsWith(stem))) return { kind: "project", role: "official account" };
  if (mentions && /\bofficial\b/.test(b) && OFFICIAL.test(a.replace(/_/g, " "))) return { kind: "project", role: "official account" };
  if (mentions) {
    // A role close to the handle: "founder @x", "building @x", "@x ambassador"
    const at = b.indexOf(`@${h}`) >= 0 ? b.indexOf(`@${h}`) : b.indexOf(`@${stem}`);
    const near = b.slice(Math.max(0, at - 40), at + h.length + 40);
    const role = ROLES.find((r) => new RegExp(`\\b${r.replace(/[-]/g, "\\-")}\\b`).test(near));
    if (role) return { kind: "team", role: role === "mod" ? "moderator" : role === "dev" ? "developer" : role };
  }
  return { kind: "personal" };
}

/**
 * The accounts doing the posting, loudest first, with what makes each one
 * worth a look. Flags are signals, not accusations: a real KOL can be a serial
 * promoter too, so the page shows the evidence and lets the user judge.
 */
export async function whoIsPushing(subject: string, posts: Post[], handle?: string): Promise<Pusher[]> {
  const by = new Map<string, Post[]>();
  for (const p of posts) by.set(p.author, [...(by.get(p.author) ?? []), p]);

  // Remember who pushed this project, then ask what else they pushed lately
  // Only personal accounts are remembered as promoters; the team posting about its own project is not a promoter
  const kinds = new Map([...by.entries()].map(([author, ps]) => [author, accountKind(author, ps.find((p) => p.bio)?.bio, handle)]));
  const authors = [...by.keys()].filter((a) => kinds.get(a)!.kind === "personal");
  const history = await recallPromoters(authors).catch(() => new Map<string, { subject: string; at: string }[]>());
  await rememberPromoters(subject, authors).catch(() => undefined);

  const list: Pusher[] = [...by.entries()].map(([author, ps]) => {
    const first = ps[0];
    const followers = first.followers;
    const ageDays = first.joined && !Number.isNaN(Date.parse(first.joined)) ? Math.floor((Date.now() - Date.parse(first.joined)) / DAY) : undefined;
    const likes = ps.map((p) => p.likes).filter((n): n is number => typeof n === "number");
    const avgLikes = likes.length ? Math.round((likes.reduce((a, b) => a + b, 0) / likes.length) * 10) / 10 : undefined;
    const others = [...new Set((history.get(author) ?? []).filter((h) => h.subject !== subject && Date.now() - Date.parse(h.at) < 30 * DAY).map((h) => h.subject))];

    const { kind, role } = kinds.get(author)!;
    const flags: string[] = [];
    if (kind !== "personal") {
      if (ps.length >= 4) flags.push(`${ps.length} posts about it this week`);
      return { author, kind, role, posts: ps.length, followers, ageDays, avgLikes, alsoPushed: [], flags };
    }
    if (ageDays !== undefined && ageDays < 90) flags.push(`account is ${ageDays} days old`);
    if (followers !== undefined && followers < 100) flags.push("under 100 followers");
    if (followers !== undefined && followers >= 5000 && avgLikes !== undefined && avgLikes < followers * 0.0005) flags.push("big following, almost no likes");
    if (others.length >= SERIAL_AT) flags.push(`pushed ${others.length} other watched projects this month`);
    if (ps.length >= 4) flags.push(`${ps.length} posts about it this week`);
    return { author, kind, posts: ps.length, followers, ageDays, avgLikes, alsoPushed: others.slice(0, 6), flags };
  });

  // Personal accounts first: they are the promoters. Then the team, then official accounts.
  const order: Record<AccountKind, number> = { personal: 0, team: 1, project: 2 };
  return list.sort((a, b) => order[a.kind] - order[b.kind] || b.posts - a.posts || (b.followers ?? 0) - (a.followers ?? 0)).slice(0, 12);
}

/** Share of posts written by the project's own or team accounts, 0 to 1. */
export function insideShare(pushers: Pusher[], totalPosts: number): number {
  if (!totalPosts) return 0;
  const n = pushers.filter((p) => p.kind !== "personal").reduce((a, p) => a + p.posts, 0);
  return Math.round((n / totalPosts) * 100) / 100;
}

/** Share of posts written by serial promoters, 0 to 1. */
export function serialShare(pushers: Pusher[], totalPosts: number): number {
  if (!totalPosts) return 0;
  const n = pushers.filter((p) => p.alsoPushed.length >= SERIAL_AT).reduce((a, p) => a + p.posts, 0);
  return Math.round((n / totalPosts) * 100) / 100;
}
