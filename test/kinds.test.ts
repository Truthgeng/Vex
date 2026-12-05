import { test } from "node:test";
import assert from "node:assert";
import { accountKind } from "../lib/server/pushers";
test("account kinds", () => {
  assert.equal(accountKind("vex_labs", "", "vex").kind, "project");
  assert.equal(accountKind("vexhq", "", "vex").kind, "project");
  assert.deepEqual(accountKind("jane", "Co-founder @vex. Ex-Binance.", "vex"), { kind: "team", role: "co-founder" });
  assert.deepEqual(accountKind("tom", "building @vex | dev", "vex"), { kind: "team", role: "developer" });
  assert.equal(accountKind("kol", "@vex ambassador 🔥", "vex").role, "ambassador");
  assert.equal(accountKind("kol2", "degen. bags in @vex", "vex").kind, "personal");
  assert.equal(accountKind("random", "crypto trader", "vex").kind, "personal");
  assert.equal(accountKind("anything", "Official account of @vexfinance", "vexfinance").kind, "personal");
  assert.equal(accountKind("vexfinance_news", "", "vexfinance").kind, "project");
});
