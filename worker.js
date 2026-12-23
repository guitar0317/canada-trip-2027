// Canada trip 2027 Web Push worker
// Bindings: KV namespace "SUBS"
// Secrets: VAPID_PUBLIC, VAPID_PRIVATE, WEBHOOK_SECRET
// Vars: SHEET_ID, VAPID_SUBJECT (mailto:)
const CORS = {
  "Access-Control-Allow-Origin": "https://guitar0317.github.io",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uDec = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...CORS } });

async function sha256hex(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function vapidHeaders(env, endpoint) {
  const aud = new URL(endpoint).origin;
  const header = b64u(new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = b64u(new TextEncoder().encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT })));
  const pub = b64uDec(env.VAPID_PUBLIC);
  const key = await crypto.subtle.importKey("jwk", {
    kty: "EC", crv: "P-256",
    x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), d: env.VAPID_PRIVATE,
  }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${header}.${payload}`));
  return { Authorization: `vapid t=${header}.${payload}.${b64u(sig)}, k=${env.VAPID_PUBLIC}` };
}

// RFC 8291 aes128gcm payload encryption
async function encryptPayload(sub, plaintext) {
  const uaPublic = b64uDec(sub.keys.p256dh);
  const authSecret = b64uDec(sub.keys.auth);
  const asKeys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asKeys.privateKey, 256);
  const enc = new TextEncoder();
  const hkdf = async (salt, ikm, info, len) => {
    const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, len * 8));
  };
  const keyInfo = new Uint8Array([...enc.encode("WebPush: info\0"), ...uaPublic, ...asPublicRaw]);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const padded = new Uint8Array([...enc.encode(plaintext), 2]); // delimiter, no extra padding
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, padded));
  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  header.set(asPublicRaw, 21);
  return new Uint8Array([...header, ...cipher]);
}

async function sendPush(env, sub, payloadObj) {
  const body = await encryptPayload(sub, JSON.stringify(payloadObj));
  const headers = await vapidHeaders(env, sub.endpoint);
  return fetch(sub.endpoint, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/octet-stream", "Content-Encoding": "aes128gcm", TTL: "86400", Urgency: "high", Topic: "canada-trip" },
    body,
  });
}

async function notifyAll(env, version) {
  const list = await env.SUBS.list({ prefix: "sub:" });
  let sent = 0, removed = 0;
  for (const k of list.keys) {
    const raw = await env.SUBS.get(k.name);
    if (!raw) continue;
    try {
      const res = await sendPush(env, JSON.parse(raw), {
        title: "加拿大行程已更新",
        body: "行程有異動，點開看最新版",
        tag: "canada-trip-update",
        url: "https://guitar0317.github.io/canada-trip-2027/",
        version,
      });
      if (res.status === 404 || res.status === 410) { await env.SUBS.delete(k.name); removed++; }
      else if (res.ok || res.status === 201) sent++;
    } catch (e) { /* keep subscription, retry next save */ }
  }
  return { sent, removed, total: list.keys.length };
}

async function currentVersion(env) {
  const url = `https://docs.google.com/spreadsheets/d/${env.SHEET_ID}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent("說明")}&headers=0`;
  const text = await (await fetch(url)).text();
  const m = text.match(/"v":"(\d{4}-\d{2}-\d{2}T[^"]+)"/);
  return m ? m[1] : null;
}

async function checkAndNotify(env, forceVersion) {
  const version = forceVersion || (await currentVersion(env));
  if (!version) return { skipped: "no-version" };
  const last = await env.SUBS.get("state:lastVersion");
  if (last === version) return { skipped: "same-version", version };
  const result = await notifyAll(env, version);
  await env.SUBS.put("state:lastVersion", version);
  return { version, ...result };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (url.pathname === "/subscribe" && req.method === "POST") {
      const sub = await req.json().catch(() => null);
      if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) return json({ error: "bad subscription" }, 400);
      const id = await sha256hex(sub.endpoint);
      await env.SUBS.put("sub:" + id, JSON.stringify(sub));
      return json({ ok: true });
    }
    if (url.pathname === "/unsubscribe" && req.method === "POST") {
      const { endpoint } = await req.json().catch(() => ({}));
      if (!endpoint) return json({ error: "no endpoint" }, 400);
      await env.SUBS.delete("sub:" + (await sha256hex(endpoint)));
      return json({ ok: true });
    }
    if (url.pathname === "/notify" && req.method === "POST") {
      if (req.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) return json({ error: "unauthorized" }, 401);
      const body = await req.json().catch(() => ({}));
      return json(await checkAndNotify(env, body.version || null));
    }
    if (url.pathname === "/weather" && req.method === "GET") {
      // Weather proxy: editor backend calls this with the webhook secret so
      // Open-Meteo quota counts against this Worker's egress, not a shared one.
      if (req.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) return json({ error: "unauthorized" }, 401);
      const upstream = "https://api.open-meteo.com/v1/forecast?" + url.searchParams.toString();
      const res = await fetch(upstream);
      return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json", ...CORS } });
    }
    if (url.pathname === "/vapid-public") return json({ key: env.VAPID_PUBLIC });
    return json({ ok: true, service: "canada-trip-push" });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkAndNotify(env, null));
  },
};
