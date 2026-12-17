/**
 * Web Push (VAPID + RFC 8291 `aes128gcm`), on Web Crypto alone.
 *
 * A Worker has no Node crypto and no `web-push` package, and the two halves of this are both
 * small enough to write down: an ES256 VAPID token that says *who* is sending, and an
 * `aes128gcm` body that only the browser's subscription can read.
 *
 * The rules that keep a deployment safe:
 *  - **No keys, no feature.** `sendWebPush` is only called after `deps.webPush` exists; a note
 *    write never waits for a notification and never fails because of one.
 *  - **A dead subscription is deleted, not retried.** `404`/`410` is the browser saying the
 *    subscription is gone, so the caller removes the row.
 *  - **Nothing secret leaves the process.** The private key and the `auth` secret are used to
 *    build one request and are never logged; a failure is reported by status code.
 */

const encoder = new TextEncoder();

/** The narrow slice of WebCrypto this file needs, typed the way the runtime accepts it. */
interface CryptoFacade {
  importKey(
    format: "raw",
    keyData: Uint8Array,
    algorithm: { name: string; namedCurve?: string },
    extractable: boolean,
    usages: string[],
  ): Promise<CryptoKey>;
  deriveBits(algorithm: { name: string; public: CryptoKey }, key: CryptoKey, length: number): Promise<ArrayBuffer>;
  exportKey(format: "raw", key: CryptoKey): Promise<ArrayBuffer>;
}

/** Base64url (no padding), the form VAPID keys and subscription fields arrive in. */
export function b64urlToBytes(value: string): Uint8Array {
  const normalised = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised + "=".repeat((4 - (normalised.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToB64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** An uncompressed P-256 point (`0x04 || x || y`) as a JWK. */
function pointToJwk(publicKey: Uint8Array): { x: string; y: string } {
  if (publicKey.byteLength !== 65 || publicKey[0] !== 0x04) {
    throw new Error("vapid_public_key_must_be_uncompressed_p256");
  }
  return { x: bytesToB64url(publicKey.slice(1, 33)), y: bytesToB64url(publicKey.slice(33, 65)) };
}

export interface VapidCredentials {
  /** Uncompressed P-256 public key, base64url (`wrangler secret put VAPID_PUBLIC_KEY`). */
  publicKey: string;
  /** The 32-byte private scalar, base64url. */
  privateKey: string;
  /** `mailto:` or an `https:` URL that a push service can contact about this sender. */
  subject: string;
}

/**
 * The ES256 VAPID token for one push service.
 *
 * `aud` is the *origin* of the subscription endpoint (the push service), not the full URL, and
 * `exp` is capped at 24 hours by the specification; twelve is used so a clock skew at the edge
 * cannot hand the service a token from the future.
 */
export async function vapidToken(creds: VapidCredentials, endpoint: string, now = Date.now()): Promise<string> {
  const audience = new URL(endpoint).origin;
  const publicKey = b64urlToBytes(creds.publicKey);
  const privateKey = b64urlToBytes(creds.privateKey);
  const { x, y } = pointToJwk(publicKey);
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", d: bytesToB64url(privateKey), x, y },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const header = bytesToB64url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = bytesToB64url(
    encoder.encode(
      JSON.stringify({
        aud: audience,
        exp: Math.floor(now / 1000) + 12 * 60 * 60,
        sub: creds.subject,
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  // Web Crypto answers an ECDSA signature as the raw `r || s` pair, which is exactly what JWS
  // wants; no DER unwrapping is needed.
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(signingInput),
  );
  return `${signingInput}.${bytesToB64url(new Uint8Array(signature))}`;
}

/**
 * Encrypt one payload for one subscription (RFC 8291, `aes128gcm`).
 *
 * The body is the 16-byte salt, a 4-byte record size, a one-byte key-id length, the sender's
 * ephemeral public key and the ciphertext — the shape a browser's push service hands to
 * `pushManager`.
 */
export async function encryptPushPayload(
  payload: Uint8Array,
  subscription: { p256dh: string; auth: string },
  recordSize = 4096,
): Promise<Uint8Array> {
  const uaPublic = b64urlToBytes(subscription.p256dh);
  const authSecret = b64urlToBytes(subscription.auth);
  if (uaPublic.byteLength !== 65 || authSecret.byteLength !== 16) {
    throw new Error("invalid_subscription_keys");
  }
  const asKeys = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  // `@cloudflare/workers-types` types the ECDH pair more narrowly than the runtime accepts (an
  // `ArrayBuffer` key and a `{ name, public }` derive), so the ECDH calls go through a façade that
  // describes exactly what this file uses. The runtime behaviour is the standard WebCrypto one.
  const subtle = crypto.subtle as unknown as CryptoFacade;
  const asPublic = new Uint8Array(await subtle.exportKey("raw", asKeys.publicKey));
  const uaKey = await subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: uaKey }, asKeys.privateKey, 256));

  // IKM = HKDF(salt = auth_secret, ikm = ecdh_secret, info = "WebPush: info\0" || ua || as)
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: authSecret,
        info: concat(encoder.encode("WebPush: info\u0000"), uaPublic, asPublic),
      },
      await crypto.subtle.importKey("raw", ecdhSecret, "HKDF", false, ["deriveBits"]),
      256,
    ),
  );
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikmKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const cek = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("Content-Encoding: aes128gcm\u0000") },
      ikmKey,
      128,
    ),
  );
  const nonce = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("Content-Encoding: nonce\u0000") },
      ikmKey,
      96,
    ),
  );

  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  // 0x02 is the last-record delimiter: the payload is everything before it.
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, tagLength: 128 },
      aesKey,
      concat(payload, new Uint8Array([2])),
    ),
  );

  const header = new Uint8Array(16 + 4 + 1 + asPublic.byteLength);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, recordSize);
  header[20] = asPublic.byteLength;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  /** `agent` draws the agent's badge in the notification; the service worker reads it. */
  kind?: string;
}

export interface PushResult {
  ok: boolean;
  status: number;
  /** The push service says this subscription no longer exists (`404`/`410`). */
  gone: boolean;
  error?: string;
}

/**
 * Send one notification. Never throws: the caller decides what a failure means (and deletes the
 * row when `gone` is true).
 */
export async function sendWebPush(
  subscription: { endpoint: string; p256dh: string; auth: string },
  message: PushMessage,
  creds: VapidCredentials,
  opts: { ttlSeconds?: number; now?: number } = {},
): Promise<PushResult> {
  try {
    const jwt = await vapidToken(creds, subscription.endpoint, opts.now);
    const body = await encryptPushPayload(
      encoder.encode(JSON.stringify(message)),
      { p256dh: subscription.p256dh, auth: subscription.auth },
    );
    const res = await fetch(subscription.endpoint, {
      method: "POST",
      headers: {
        TTL: String(opts.ttlSeconds ?? 86_400),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        Authorization: `vapid t=${jwt}, k=${creds.publicKey}`,
        Urgency: "normal",
      },
      body,
      // A push service that hangs must not hold the write's tail open.
      signal: AbortSignal.timeout(5_000),
    });
    await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, gone: res.status === 404 || res.status === 410 };
  } catch (err) {
    return { ok: false, status: 0, gone: false, error: err instanceof Error ? err.name : "fetch_failed" };
  }
}

/** The message a note change becomes; the service worker only has to show it. */
export function notePushMessage(input: {
  kind: "note" | "comment";
  title: string;
  actor: string;
  noteId: string;
  excerpt?: string;
  eventType: string;
}): PushMessage {
  const deleted = input.eventType.endsWith(".deleted") || input.eventType.endsWith(".purged");
  const what = deleted ? "삭제" : input.kind === "comment" ? "댓글" : "새 글";
  const title = `${input.actor} · ${what}`;
  const body = deleted
    ? `${input.title || input.noteId} 노트가 삭제됐습니다.`
    : input.kind === "comment"
      ? `${input.title || input.noteId}: ${(input.excerpt ?? "").slice(0, 120)}`
      : `${input.title || input.noteId}${input.excerpt ? ` — ${input.excerpt.slice(0, 100)}` : ""}`;
  return {
    title,
    body,
    url: input.kind === "comment" ? `/?note=${input.noteId}#comments` : `/?note=${input.noteId}`,
    tag: `${input.kind}:${input.noteId}`,
    kind: input.actor,
  };
}
