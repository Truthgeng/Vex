import { test } from "node:test";
import assert from "node:assert";
import { aboutFields, tweets, users } from "../lib/server/xhealth";
import { judge } from "../lib/server/verdict";

test("reads users from TikHub's flat shape and X's legacy shape", () => {
  const flat = { data: { followers: [{ screen_name: "Bot1", followers_count: 3, statuses_count: 0, created_at: new Date().toUTCString(), default_profile_image: true }] } };
  const legacy = { data: { user: { result: { legacy: { screen_name: "Proj", followers_count: 52000, friends_count: 10, created_at: "Tue Mar 01 10:00:00 +0000 2022" }, is_blue_verified: true } } } };
  assert.deepEqual(users(flat)[0].screen, "bot1");
  assert.equal(users(flat)[0].defaultAvatar, true);
  const p = users(legacy)[0];
  assert.equal(p.screen, "proj");
  assert.equal(p.followers, 52000);
});

test("reads tweets with author, likes and views, and spots retweets", () => {
  const raw = { data: { timeline: [
    { tweet_id: "2", text: "gm", favorites: 12, views: "4000", author: { screen_name: "Proj" } },
    { tweet_id: "1", text: "RT @x: hi", favorites: 900, author: { screen_name: "Proj" } },
  ] } };
  const t = tweets(raw);
  assert.equal(t.length, 2);
  assert.deepEqual(t[0], { author: "proj", likes: 12, views: 4000, retweet: false });
  assert.equal(t[1].retweet, true);
});

test("reads About this account fields loosely", () => {
  const raw = { data: { about_profile: { account_based_in: "Nigeria", username_changes: { count: "3", last_changed_at_msec: "1730000000000" } } } };
  const a = aboutFields(raw);
  assert.equal(a.basedIn, "Nigeria");
  assert.equal(a.usernameChanges, 3);
  assert.ok(a.lastChange?.startsWith("2024"));
});

test("recycled account and bought followers lower the score", () => {
  const clean = judge(null, null, { xhealth: { handle: "p", usernameChanges: 0, followers: 9000, posts: { count: 10, avgLikes: 120, likesPerThousandFollowers: 13 }, followerSample: { size: 40, tiny: 2, fresh: 1, noAvatar: 1, empty: 1, suspicious: 1 } } });
  const bad = judge(null, null, { xhealth: { handle: "p", usernameChanges: 3, lastUsernameChange: new Date(Date.now() - 30 * 86_400_000).toISOString(), followers: 50000, posts: { count: 10, avgLikes: 12, likesPerThousandFollowers: 0.24 }, followerSample: { size: 40, tiny: 30, fresh: 25, noAvatar: 20, empty: 18, suspicious: 28 } } });
  assert.ok(bad.score < clean.score);
  assert.ok(bad.reasons.some((r) => r.includes("changed its username 3 times")));
  assert.ok(bad.reasons.some((r) => r.includes("look bought")));
});

test("old rebrands and a big account's normal engagement are not held against it", () => {
  const big = judge(null, null, { xhealth: { handle: "celo", usernameChanges: 6, lastUsernameChange: "2021-03-01T00:00:00Z", followers: 502000, posts: { count: 10, avgLikes: 69, likesPerThousandFollowers: 0.14 }, followerSample: { size: 40, tiny: 6, fresh: 4, noAvatar: 3, empty: 2, suspicious: 6 } } });
  assert.ok(!big.reasons.some((r) => r.includes("recycled")));
  assert.ok(!big.reasons.some((r) => r.includes("barely engages")));
  assert.ok(big.reasons.some((r) => r.includes("not recently")));
});
