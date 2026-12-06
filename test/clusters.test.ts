import { test } from "node:test";
import assert from "node:assert";
import { judge } from "../lib/server/verdict";
import { describeCluster } from "../lib/server/clusters";
import type { InsiderSignals } from "../lib/types";

const snap = { chain: "celo" as const, contract: "0xc", symbol: "T", holdersCount: 100, top: [], contracts: [], topTenShare: 0.3, at: "" };

test("a big group of linked wallets lowers the score, more when the deployer is in it", () => {
  const base: InsiderSignals = { snapshot: snap, moves: [], sold: false };
  const shared: InsiderSignals = { ...base, clusters: [{ wallets: ["0x1", "0x2", "0x3"], share: 0.14, via: "0xf", how: "same funder", includesDeployer: false }] };
  const dep: InsiderSignals = { ...base, clusters: [{ wallets: ["0x1", "0xd"], share: 0.14, via: "0xd", how: "funded by the deployer", includesDeployer: true }] };
  const a = judge(null, null, { insiders: base }).score, b = judge(null, null, { insiders: shared }).score, c = judge(null, null, { insiders: dep }).score;
  assert.ok(b < a && c < b);
  assert.ok(judge(null, null, { insiders: shared }).reasons.some((r) => r.includes("funded by the same address")));
});

test("a small group is reported without counting against the project", () => {
  const small: InsiderSignals = { snapshot: snap, moves: [], sold: false, clusters: [{ wallets: ["0x1", "0x2"], share: 0.02, via: "0xf", how: "same funder", includesDeployer: false }] };
  const r = judge(null, null, { insiders: small });
  assert.equal(r.score, judge(null, null, { insiders: { snapshot: snap, moves: [], sold: false } }).score);
  assert.ok(r.reasons.some((x) => x.includes("2 top wallets") && x.includes("2%")));
});

test("describes a group in one plain sentence", () => {
  assert.equal(describeCluster({ wallets: ["a", "b", "c"], share: 0.183, via: "0x1234567890abcdef", how: "same funder", includesDeployer: false }), "3 top wallets were funded by the same address 0x1234…cdef. Together they hold 18% of supply.");
  assert.equal(describeCluster({ wallets: ["a", "dep"], share: 0.0088, via: "dep", how: "funded by the deployer", includesDeployer: true }), "A top wallet was funded by the deployer. With the deployer they hold 0.9% of supply.");
});
