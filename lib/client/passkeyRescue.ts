"use client";
import { p256 } from "@noble/curves/p256";
import type { PasskeyCredential } from "@altananetwork/sdk";

/**
 * Rebuilds a passkey wallet's credential when its key is not in Altana's
 * KeyStore yet (a wallet that has never sent a transaction), which the SDK's
 * recoverFromPasskey can't do.
 *
 * A passkey never reveals its public key after creation, but an ECDSA
 * signature does up to two candidates for it. Two signatures from the same
 * passkey share exactly one candidate: that is the key. The wallet address
 * comes from the passkey's userHandle, written there when the wallet was made.
 * Two Face ID or Touch ID prompts, nothing leaves the browser.
 */
export async function rescuePasskey(): Promise<{ wallet: `0x${string}`; credential: PasskeyCredential }> {
  const first = await assert();
  const second = await assert(first.rawId);

  const handle = new Uint8Array(first.userHandle);
  if (handle.length !== 20) throw new Error("This passkey wasn't made by a Vex wallet.");
  const wallet = `0x${hex(handle)}` as `0x${string}`;

  const a = await candidates(first);
  const b = await candidates(second);
  const key = a.find((k) => b.includes(k));
  if (!key) throw new Error("Couldn't rebuild this passkey. Try again.");

  return {
    wallet,
    credential: { kind: "webauthn", id: first.id, publicKey: `0x${key}`, rpId: window.location.hostname },
  };
}

type Assertion = { id: string; rawId: ArrayBuffer; userHandle: ArrayBuffer; authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer; signature: ArrayBuffer };

async function assert(only?: ArrayBuffer): Promise<Assertion> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: window.location.hostname,
      allowCredentials: only ? [{ type: "public-key", id: only }] : [],
      userVerification: "preferred",
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("No passkey selected.");
  const r = cred.response as AuthenticatorAssertionResponse;
  if (!r.userHandle) throw new Error("This passkey doesn't carry a wallet address.");
  return { id: cred.id, rawId: cred.rawId, userHandle: r.userHandle, authenticatorData: r.authenticatorData, clientDataJSON: r.clientDataJSON, signature: r.signature };
}

/** The public keys (flat x||y hex) that could have made this signature. */
async function candidates(x: Assertion): Promise<string[]> {
  const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", x.clientDataJSON));
  const auth = new Uint8Array(x.authenticatorData);
  const signed = new Uint8Array(auth.length + clientHash.length);
  signed.set(auth);
  signed.set(clientHash, auth.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", signed));
  const sig = p256.Signature.fromDER(new Uint8Array(x.signature));
  const out: string[] = [];
  for (const bit of [0, 1]) {
    try {
      const point = sig.addRecoveryBit(bit).recoverPublicKey(digest);
      out.push(hex(point.toRawBytes(false).slice(1)));
    } catch { /* not this bit */ }
  }
  return out;
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
