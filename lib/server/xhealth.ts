import type { XHealth } from "@/lib/types";
import type { Payer } from "./pay";

/**
 * The project's own X account, through TikHub's X tools on buy's gateway,
 * paid on Celo. These keep working while buy's X search is switched off.
 * A scan reads only the latest posts; a deep check adds the account's
 * history and a sample of its followers.
 */
const TOOL = "/v1/social/x/tools/";
export const X_USER_POSTS = `${TOOL}tikhub-api-v1-twitter-web-fetch-user-post-tweet`;
const X_PROFILE = `${TOOL}tikhub-api-v1-twitter-web-fetch-user-profile`;
const X_ABOUT = `${TOOL}tikhub-api-v1-twitter-web-fetch-user-about`;
const X_FOLLOWERS = `${TOOL}tikhub-api-v1-twitter-web-fetch-user-followers`;
const MAX = () => process.env.MAX_X_TOOL || "0.01";
const DAY = 86_400_000;

export async function accountHealth(handle: string, pay: Payer, deep: boolean): Promise<XHealth> {
  const q = { queryParams: { screen_name: handle } };
  const [postsRaw, profileRaw, aboutRaw, followersRaw] = await Promise.all([
    pay("x-user-posts", X_USER_POSTS, q, MAX()).catch((e) => (console.error("x-user-posts failed", e), null)),
    deep ? pay("x-profile", X_PROFILE, q, MAX()).catch(() => null) : null,
    deep ? pay("x-about", X_ABOUT, q, MAX()).catch(() => null) : null,
    deep ? pay("x-followers", X_FOLLOWERS, q, MAX()).catch(() => null) : null,
  ]);
  if (!postsRaw && !profileRaw && !aboutRaw && !followersRaw) throw new Error("x tools returned nothing");

  const h = handle.toLowerCase();
  const me = users(profileRaw).find((u) => u.screen === h) ?? users(postsRaw).find((u) => u.screen === h) ?? users(aboutRaw).find((u) => u.screen === h);
  const about = aboutFields(aboutRaw);

  const out: XHealth = {
    handle: h,
    followers: me?.followers,
    following: me?.following,
    createdAt: me?.created ?? about.created,
    basedIn: about.basedIn,
    usernameChanges: about.usernameChanges,
    lastUsernameChange: about.lastChange,
    verified: me?.verified,
  };

  const own = tweets(postsRaw).filter((t) => t.author === h && !t.retweet).slice(0, 10);
  if (own.length) {
    const avgLikes = Math.round(own.reduce((a, t) => a + t.likes, 0) / own.length);
    const views = own.filter((t) => t.views !== undefined);
    out.posts = {
      count: own.length,
      avgLikes,
      avgViews: views.length ? Math.round(views.reduce((a, t) => a + (t.views ?? 0), 0) / views.length) : undefined,
      likesPerThousandFollowers: out.followers ? Math.round((avgLikes / out.followers) * 1000 * 100) / 100 : undefined,
    };
  }

  const sample = users(followersRaw).filter((u) => u.screen !== h);
  if (sample.length >= 5) {
    const flags = sample.map((u) => ({
      tiny: (u.followers ?? 0) < 20,
      fresh: !!u.created && Date.now() - Date.parse(u.created) < 90 * DAY,
      noAvatar: u.defaultAvatar === true,
      empty: u.statuses === 0,
    }));
    const count = (k: keyof (typeof flags)[number]) => flags.filter((f) => f[k]).length;
    out.followerSample = {
      size: sample.length,
      tiny: count("tiny"),
      fresh: count("fresh"),
      noAvatar: count("noAvatar"),
      empty: count("empty"),
      // Two or more marks at once is what a bought account usually looks like
      suspicious: flags.filter((f) => Number(f.tiny) + Number(f.fresh) + Number(f.noAvatar) + Number(f.empty) >= 2).length,
    };
  }
  return out;
}

type User = { screen: string; followers?: number; following?: number; created?: string; verified?: boolean; defaultAvatar?: boolean; statuses?: number };
type Tweet = { author: string; likes: number; views?: number; retweet: boolean };

/** Every user object in a reply, whatever the nesting (TikHub flat or X's legacy shape). */
export function users(raw: unknown): User[] {
  const found = new Map<string, User>();
  walk(raw, (o) => {
    const l = (o.legacy && typeof o.legacy === "object" ? o.legacy : o) as Record<string, any>;
    const screen = l.screen_name ?? o.screen_name;
    if (typeof screen !== "string") return false;
    const followers = num(l.followers_count ?? o.followers_count ?? o.followers ?? o.sub_count);
    if (followers === undefined && num(l.statuses_count ?? o.statuses_count ?? o.statuses) === undefined && !(l.created_at ?? o.created_at)) return false;
    const u: User = {
      screen: screen.toLowerCase(),
      followers,
      following: num(l.friends_count ?? o.friends_count ?? o.following ?? o.friends),
      created: str(l.created_at ?? o.created_at ?? o.core?.created_at),
      verified: bool(o.is_blue_verified ?? l.verified ?? o.blue_verified ?? o.verified),
      defaultAvatar: bool(l.default_profile_image ?? o.default_profile_image) ?? (typeof (l.profile_image_url_https ?? o.avatar) === "string" ? /default_profile/.test(l.profile_image_url_https ?? o.avatar) : undefined),
      statuses: num(l.statuses_count ?? o.statuses_count ?? o.statuses),
    };
    if (!found.has(u.screen)) found.set(u.screen, u);
    return true;
  });
  return [...found.values()];
}

/** Every tweet in a reply, with its author, likes and views. */
export function tweets(raw: unknown): Tweet[] {
  const out: Tweet[] = [];
  walk(raw, (o) => {
    const l = (o.legacy && typeof o.legacy === "object" ? o.legacy : o) as Record<string, any>;
    const text = l.full_text ?? o.text ?? o.full_text;
    if (typeof text !== "string") return false;
    const user = o.author ?? o.user ?? o.user_info ?? o.core?.user_results?.result?.legacy ?? o.core?.user_results?.result?.core;
    const author = typeof user === "string" ? user : user?.screen_name ?? user?.username;
    if (typeof author !== "string") return false;
    out.push({
      author: author.replace(/^@/, "").toLowerCase(),
      likes: num(l.favorite_count ?? o.favorites ?? o.likes ?? o.favorite_count) ?? 0,
      views: num(o.views ?? o.view_count ?? o.views?.count),
      retweet: /^RT @/.test(text) || !!(o.retweeted_status ?? o.retweeted_tweet),
    });
    return true;
  });
  return out;
}

/** X's "About this account": country, username changes, join date. Field names vary, so match loosely. */
export function aboutFields(raw: unknown): { basedIn?: string; usernameChanges?: number; lastChange?: string; created?: string } {
  const r: { basedIn?: string; usernameChanges?: number; lastChange?: string; created?: string } = {};
  walk(raw, (o) => {
    for (const [k, v] of Object.entries(o)) {
      const key = k.toLowerCase();
      if (r.basedIn === undefined && /based_?in|account_?based|country/.test(key) && typeof v === "string" && v) r.basedIn = v;
      if (r.usernameChanges === undefined && /username_?changes/.test(key)) {
        const n = typeof v === "object" && v ? num((v as any).count ?? (v as any).total) : num(v);
        if (n !== undefined) r.usernameChanges = n;
        const last = typeof v === "object" && v ? str((v as any).last_changed_at_msec ? new Date(Number((v as any).last_changed_at_msec)).toISOString() : (v as any).last_changed_at) : undefined;
        if (last) r.lastChange = last;
      }
      if (r.created === undefined && /^created_?at$/.test(key) && typeof v === "string") r.created = v;
    }
    return false;
  });
  return r;
}

function walk(node: unknown, visit: (o: Record<string, any>) => boolean, depth = 0) {
  if (!node || typeof node !== "object" || depth > 12) return;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit, depth + 1));
  const o = node as Record<string, any>;
  if (visit(o)) return;
  for (const v of Object.values(o)) walk(v, visit, depth + 1);
}

const num = (v: unknown) => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
