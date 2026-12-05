import type { Post, SocialSignals } from "@/lib/types";
import type { Payer } from "./pay";

/** buy route for X search (TikHub behind the gateway). Body: { query, type: "latest" | "top" }. */
const X_SEARCH = "/v1/social/x/posts/search";
const MAX_X = () => process.env.MAX_X_SEARCH || "0.02";

const DAY = 86_400_000;

/** TikHub X tools on the gateway, used when its X search is switched off. */
const X_USER_POSTS = "/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-user-post-tweet";
const X_REPLIES = "/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-latest-post-comments";
const X_REPLIES_2 = "/v1/social/x/tools/tikhub-api-v1-twitter-web-fetch-post-comments";
const MAX_TOOL = () => process.env.MAX_X_TOOL || "0.01";

/** Where the X data came from: a search for posts tagging the project, or replies under its own posts. */
export type XSource = "search" | "replies";

/**
 * Posts from the last 7 days that tag the handle, not posts by the project
 * itself. A scan buys one search (latest); a deep check buys latest and top.
 *
 * When the gateway's X search is down (it answers 404 before any payment),
 * Vex reads the replies under the project's latest posts instead: fewer
 * accounts, but the same question of who is engaging and what they look like.
 */
export async function postsTagging(handle: string, pay: Payer, deep = true): Promise<{ posts: Post[]; source: XSource }> {
  try {
    return { posts: await searchTagging(handle, pay, deep), source: "search" };
  } catch (e) {
    if (!/x-search returned (404|410|503)/.test((e as Error).message)) throw e;
    return { posts: await repliesTo(handle, pay, deep), source: "replies" };
  }
}

/** Replies under the project's latest posts: one post on a scan, three on a deep check. */
async function repliesTo(handle: string, pay: Payer, deep: boolean): Promise<Post[]> {
  const h = handle.toLowerCase();
  const own = readPosts(await pay("x-user-posts", X_USER_POSTS, { queryParams: { screen_name: handle } }, MAX_TOOL()))
    .filter((p) => p.author === h && /^\d+$/.test(p.id))
    .sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))
    .slice(0, deep ? 3 : 1);
  if (!own.length) return [];
  const pages = await Promise.allSettled(own.map((p) => replies(p.id, pay)));
  const ok = pages.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (!ok.length) throw (pages[0] as PromiseRejectedResult).reason;
  const byId = new Map<string, Post>();
  for (const p of ok.flatMap(readPosts)) if (p.author !== h) byId.set(p.id, p);
  return [...byId.values()];
}

/**
 * Replies to one post. Two TikHub tools do this on the gateway; when the first
 * fails on the provider's side the gateway says the payment did not settle,
 * so trying the second costs nothing extra.
 */
async function replies(tweetId: string, pay: Payer): Promise<unknown> {
  try {
    return await pay("x-replies", X_REPLIES, { queryParams: { tweet_id: tweetId } }, MAX_TOOL());
  } catch (e) {
    if (!/"paymentSettled":false/.test((e as Error).message)) throw e;
    return pay("x-replies", X_REPLIES_2, { queryParams: { tweet_id: tweetId } }, MAX_TOOL());
  }
}

async function searchTagging(handle: string, pay: Payer, deep: boolean): Promise<Post[]> {
  const query = `@${handle} -from:${handle} within_time:7d`;
  const pages = await Promise.all(
    (deep ? ["latest", "top"] : ["latest"]).map((type) => pay("x-search", X_SEARCH, { query, type }, MAX_X())),
  );
  const byId = new Map<string, Post>();
  for (const p of pages.flatMap(readPosts)) byId.set(p.id, p);
  const h = handle.toLowerCase();
  // X search matches loosely, so keep only posts that really mention the handle
  return [...byId.values()].filter((p) => p.author !== h && p.text.toLowerCase().includes(`@${h}`));
}

/**
 * Pulls posts out of whatever shape the search returns. Walks the reply and
 * takes any object that has post text and an author.
 */
export function readPosts(raw: unknown): Post[] {
  const out: Post[] = [];
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 8) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    const o = node as Record<string, any>;
    const text = o.full_text ?? o.text ?? o.legacy?.full_text;
    const user = o.user_info ?? o.user ?? o.author ?? o.core?.user_results?.result?.legacy;
    const author = typeof user === "string" ? user : user?.screen_name ?? user?.username;
    if (typeof text === "string" && typeof author === "string") {
      out.push({
        id: String(o.tweet_id ?? o.id_str ?? o.rest_id ?? o.id ?? `${author}:${text.slice(0, 32)}`),
        text,
        author: author.replace(/^@/, "").toLowerCase(),
        followers: toNum(user?.followers_count ?? user?.followers),
        joined: typeof user === "object" ? user?.created_at : undefined,
        likes: toNum(o.favorite_count ?? o.favorites ?? o.likes),
        bio: typeof user === "object" && typeof (user?.description ?? user?.bio) === "string" ? (user.description ?? user.bio) : undefined,
      });
      return;
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(raw, 0);
  return out;
}

export function socialSignals(posts: Post[]): SocialSignals {
  const byAuthor = new Map<string, Post[]>();
  for (const p of posts) byAuthor.set(p.author, [...(byAuthor.get(p.author) ?? []), p]);
  const counts = [...byAuthor.values()].map((l) => l.length).sort((a, b) => b - a);
  const topThree = counts.slice(0, 3).reduce((a, b) => a + b, 0);

  // Copy-paste: same text once handles, links and numbers are stripped
  const shape = (t: string) => t.toLowerCase().replace(/@\w+|https?:\/\/\S+|\d+/g, "").replace(/\W+/g, " ").trim();
  const seen = new Map<string, number>();
  for (const p of posts) seen.set(shape(p.text), (seen.get(shape(p.text)) ?? 0) + 1);
  const copies = posts.filter((p) => shape(p.text).length > 20 && (seen.get(shape(p.text)) ?? 0) > 1).length;

  const accounts = [...byAuthor.values()].map((l) => l[0]);
  const withFollowers = accounts.filter((a) => a.followers !== undefined);
  const withAge = accounts.filter((a) => a.joined && !Number.isNaN(Date.parse(a.joined)));

  return {
    posts: posts.length,
    accounts: byAuthor.size,
    topThreeShare: ratio(topThree, posts.length),
    copyPasteShare: ratio(copies, posts.length),
    tinyAccountShare: ratio(withFollowers.filter((a) => a.followers! < 100).length, withFollowers.length),
    newAccountShare: ratio(withAge.filter((a) => Date.now() - Date.parse(a.joined!) < 90 * DAY).length, withAge.length),
    sample: posts.slice(0, 5).map((p) => ({ author: p.author, text: p.text.slice(0, 200), url: `https://x.com/${p.author}/status/${p.id}` })),
  };
}

const ratio = (a: number, b: number) => (b ? Math.round((a / b) * 100) / 100 : 0);
const toNum = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));
