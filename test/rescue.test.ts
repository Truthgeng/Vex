import { test } from "node:test";
import assert from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { p256 } from "@noble/curves/p256";

// Same maths as lib/client/passkeyRescue.ts: two WebAuthn-style signatures share exactly one recoverable key
const sha = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
function sign(priv: Uint8Array) {
  const auth = randomBytes(37), client = randomBytes(120);
  const digest = sha(new Uint8Array([...auth, ...sha(client)]));
  const der = p256.sign(digest, priv, { lowS: false }).toDERRawBytes();
  return { digest, der };
}
function cands(x: { digest: Uint8Array; der: Uint8Array }) {
  const sig = p256.Signature.fromDER(x.der);
  return [0, 1].flatMap((bit) => { try { return [hex(sig.addRecoveryBit(bit).recoverPublicKey(x.digest).toRawBytes(false).slice(1))]; } catch { return []; } });
}
test("two passkey signatures rebuild the public key", () => {
  for (let i = 0; i < 20; i++) {
    const priv = p256.utils.randomPrivateKey();
    const want = hex(p256.getPublicKey(priv, false).slice(1));
    const a = cands(sign(priv)), b = cands(sign(priv));
    assert.equal(a.find((k) => b.includes(k)), want);
  }
});
