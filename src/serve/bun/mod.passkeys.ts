// Passkeys for the operator gate (Nat 2026-12-07: "make it support finger print login! and register").
//
// A dashboard (god, village, bridge) unlocks this server with the operator token, or with a passkey registered
// before: Touch ID, Windows Hello, a phone. WebAuthn checked here with node:crypto alone, no dependency:
//   register   POST /api/auth/passkey/register/options  + /verify    OPERATOR TOKEN ONLY (a passkey session cannot
//              add passkeys, so a passkey never grows into more than one)
//   login      POST /api/auth/passkey/login/options     + /verify    no token; success returns a session token
//                                                                   (mps1_…, 12 h, in memory) the dashboard then
//                                                                   uses exactly like the operator token
// The relying party is the dashboard's own origin (rpId = its hostname): a passkey registered on god works on god.
// Attestation "none"; user verification REQUIRED (the fingerprint, not only presence). Challenges are single use
// and live 2 minutes. Credentials (public keys only) live next to the token file, 0600: <token-file>.passkeys.json.
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, constants } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

type Stored = { id: string; rpId: string; alg: number; jwk: JsonWebKey; signCount: number; created: string; name: string };
type Challenge = { origin: string; kind: 'create' | 'get'; expires: number };

const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const fromB64u = (s: unknown) => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]{1,8192}$/.test(s)) throw new Error('bad_base64url');
  return new Uint8Array(Buffer.from(s, 'base64url'));
};
const sha256 = (b: Uint8Array | string) => new Uint8Array(createHash('sha256').update(b).digest());
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && timingSafeEqual(a, b);

// Minimal CBOR decoder: what WebAuthn uses (unsigned/negative ints, byte/text strings, arrays, maps, simple values).
export function decodeCBOR(bytes: Uint8Array): { value: unknown; end: number } {
  let i = 0;
  const len = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return bytes[i++];
    if (info === 25) { const v = (bytes[i] << 8) | bytes[i + 1]; i += 2; return v; }
    if (info === 26) { const v = ((bytes[i] << 24) >>> 0) + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3]; i += 4; return v; }
    throw new Error('cbor_unsupported_length');
  };
  const item = (depth: number): unknown => {
    if (depth > 16 || i >= bytes.length) throw new Error('cbor_truncated');
    const head = bytes[i++], major = head >> 5, info = head & 31;
    if (major === 0) return len(info);
    if (major === 1) return -1 - len(info);
    if (major === 2 || major === 3) {
      const n = len(info);
      if (i + n > bytes.length) throw new Error('cbor_truncated');
      const s = bytes.slice(i, i + n); i += n;
      return major === 2 ? s : new TextDecoder().decode(s);
    }
    if (major === 4) { const n = len(info); const a: unknown[] = []; for (let k = 0; k < n; k++) a.push(item(depth + 1)); return a; }
    if (major === 5) { const n = len(info); const m = new Map<unknown, unknown>(); for (let k = 0; k < n; k++) { const key = item(depth + 1); m.set(key, item(depth + 1)); } return m; }
    if (major === 7) { if (info === 20) return false; if (info === 21) return true; if (info === 22) return null; }
    throw new Error('cbor_unsupported');
  };
  const value = item(0);
  return { value, end: i };
}

// COSE public key (EC2 P-256 / ES256, or RSA / RS256) as a JWK node:crypto can verify with
function coseToJwk(cose: Map<unknown, unknown>): { alg: number; jwk: JsonWebKey } {
  const kty = cose.get(1), alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    const x = cose.get(-2), y = cose.get(-3);
    if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) throw new Error('bad_ec_key');
    return { alg: -7, jwk: { kty: 'EC', crv: 'P-256', x: b64u(x), y: b64u(y) } };
  }
  if (kty === 3 && alg === -257) {
    const n = cose.get(-1), e = cose.get(-2);
    if (!(n instanceof Uint8Array) || !(e instanceof Uint8Array)) throw new Error('bad_rsa_key');
    return { alg: -257, jwk: { kty: 'RSA', n: b64u(n), e: b64u(e) } };
  }
  throw new Error('unsupported_key_type');
}

type AuthData = { rpIdHash: Uint8Array; flags: number; signCount: number; credId?: Uint8Array; cose?: Map<unknown, unknown> };
function parseAuthData(a: Uint8Array): AuthData {
  if (a.length < 37) throw new Error('bad_auth_data');
  const flags = a[32];
  const signCount = ((a[33] << 24) >>> 0) + (a[34] << 16) + (a[35] << 8) + a[36];
  const out: AuthData = { rpIdHash: a.slice(0, 32), flags, signCount };
  if (flags & 0x40) { // attested credential data
    if (a.length < 55) throw new Error('bad_auth_data');
    const idLen = (a[53] << 8) | a[54];
    out.credId = a.slice(55, 55 + idLen);
    const key = decodeCBOR(a.slice(55 + idLen));
    if (!(key.value instanceof Map)) throw new Error('bad_cose_key');
    out.cose = key.value;
  }
  return out;
}

const SESSION_MS = 12 * 3600_000, PASS_MS = 5 * 60_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function createPasskeys(file: string | undefined) {
  const challenges = new Map<string, Challenge>();
  const sessions = new Map<string, number>(); // sha256(session) hex -> expires
  const passes = new Map<string, { to: string; expires: number; until?: number }>(); // sha256(pass) hex
  const openSession = (until = Date.now() + SESSION_MS) => {
    const now = Date.now();
    for (const [k, exp] of sessions) if (exp <= now) sessions.delete(k);
    if (sessions.size >= 256) throw Object.assign(new Error('too_many_sessions'), { status: 429 });
    const token = 'mps1_' + randomBytes(32).toString('hex');
    sessions.set(hash(token), until);
    return { token, expiresIn: Math.floor((until - now) / 1000) };
  };
  let creds: Stored[] = [];
  // Read again before every use: a second server with the same key file writes it too.
  const load = () => { if (file && existsSync(file)) { try { creds = JSON.parse(readFileSync(file, 'utf8')).credentials ?? []; } catch { /* keep what we know */ } } };
  load();
  const save = () => {
    if (!file) return;
    writeFileSync(file + '.tmp', JSON.stringify({ credentials: creds }, null, 2), { mode: 0o600 });
    renameSync(file + '.tmp', file);
  };
  const rpIdOf = (origin: string) => new URL(origin).hostname;
  const issue = (origin: string, kind: Challenge['kind']) => {
    const now = Date.now();
    for (const [k, c] of challenges) if (c.expires <= now) challenges.delete(k);
    if (challenges.size >= 256) throw Object.assign(new Error('too_many_challenges'), { status: 429 });
    const challenge = b64u(randomBytes(32));
    challenges.set(challenge, { origin, kind, expires: now + 120_000 });
    return challenge;
  };
  // clientDataJSON: the right ceremony, a challenge we issued for this origin (used once), from this origin
  const checkClient = (raw: Uint8Array, origin: string, kind: Challenge['kind']) => {
    let c: { type?: string; challenge?: string; origin?: string; crossOrigin?: boolean };
    try { c = JSON.parse(new TextDecoder().decode(raw)); } catch { throw new Error('bad_client_data'); }
    if (c.type !== (kind === 'create' ? 'webauthn.create' : 'webauthn.get')) throw new Error('wrong_ceremony');
    const pending = typeof c.challenge === 'string' ? challenges.get(c.challenge) : undefined;
    if (!pending || pending.kind !== kind || pending.origin !== origin || pending.expires <= Date.now()) throw new Error('challenge_invalid');
    challenges.delete(c.challenge!);
    if (c.origin !== origin || c.crossOrigin) throw new Error('origin_mismatch');
  };
  const checkFlags = (d: AuthData, origin: string) => {
    if (!same(d.rpIdHash, sha256(rpIdOf(origin)))) throw new Error('rp_id_mismatch');
    if (!(d.flags & 0x01)) throw new Error('user_not_present');
    if (!(d.flags & 0x04)) throw new Error('user_not_verified');
  };
  return {
    count: (origin: string) => creds.filter(c => c.rpId === rpIdOf(origin)).length,
    registerOptions(origin: string) {
      load();
      const rpId = rpIdOf(origin);
      return {
        challenge: issue(origin, 'create'),
        rp: { id: rpId, name: `maw herdr (${rpId})` },
        user: { id: b64u(sha256('maw-operator:' + rpId).slice(0, 16)), name: 'operator', displayName: 'maw operator' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        attestation: 'none', timeout: 120_000,
        excludeCredentials: creds.filter(c => c.rpId === rpId).map(c => ({ type: 'public-key', id: c.id })),
      };
    },
    registerVerify(origin: string, body: unknown, name: string) {
      load();
      const b = body as { id?: unknown; response?: { clientDataJSON?: unknown; attestationObject?: unknown } };
      checkClient(fromB64u(b?.response?.clientDataJSON), origin, 'create');
      const att = decodeCBOR(fromB64u(b?.response?.attestationObject)).value;
      if (!(att instanceof Map) || !(att.get('authData') instanceof Uint8Array)) throw new Error('bad_attestation');
      const d = parseAuthData(att.get('authData') as Uint8Array);
      checkFlags(d, origin);
      if (!d.credId || !d.cose) throw new Error('no_credential');
      const { alg, jwk } = coseToJwk(d.cose);
      createPublicKey({ key: jwk, format: 'jwk' }); // throws on a key node cannot use
      const id = b64u(d.credId);
      if (creds.some(c => c.id === id)) throw new Error('already_registered');
      if (creds.length >= 32) throw new Error('too_many_passkeys');
      creds.push({ id, rpId: rpIdOf(origin), alg, jwk, signCount: d.signCount, created: new Date().toISOString(), name: name.slice(0, 64) });
      save();
      return { ok: true, id, count: creds.filter(c => c.rpId === rpIdOf(origin)).length };
    },
    loginOptions(origin: string) {
      load();
      const rpId = rpIdOf(origin);
      const allow = creds.filter(c => c.rpId === rpId).map(c => ({ type: 'public-key', id: c.id }));
      return { challenge: allow.length ? issue(origin, 'get') : '', rpId, allowCredentials: allow, userVerification: 'required', timeout: 120_000 };
    },
    loginVerify(origin: string, body: unknown) {
      load();
      const b = body as { id?: unknown; response?: { clientDataJSON?: unknown; authenticatorData?: unknown; signature?: unknown } };
      const cred = creds.find(c => c.id === b?.id && c.rpId === rpIdOf(origin));
      if (!cred) throw new Error('unknown_passkey');
      const client = fromB64u(b?.response?.clientDataJSON);
      checkClient(client, origin, 'get');
      const authData = fromB64u(b?.response?.authenticatorData);
      const d = parseAuthData(authData);
      checkFlags(d, origin);
      const signed = Buffer.concat([authData, sha256(client)]);
      const key = createPublicKey({ key: cred.jwk, format: 'jwk' });
      const sig = fromB64u(b?.response?.signature);
      const ok = cred.alg === -7 ? verify('sha256', signed, { key, dsaEncoding: 'der' }, sig)
        : verify('sha256', signed, { key, padding: constants.RSA_PKCS1_PADDING }, sig);
      if (!ok) throw new Error('bad_signature');
      // a counter that does not move forward is a cloned authenticator; 0/0 means the authenticator keeps none
      if ((d.signCount || cred.signCount) && d.signCount <= cred.signCount) throw new Error('sign_count_replay');
      cred.signCount = d.signCount; save();
      return openSession();
    },
    // What a link carries instead of the key: it opens one page (its origin), once, within five minutes. Made by a
    // session, it opens one that ends when that session ends, so passes cannot keep a session alive for ever.
    makePass(to: string, bearer: string) {
      const now = Date.now(), until = sessions.get(hash(bearer));
      if (bearer.startsWith('mps1_') && !(until! > now)) throw new Error('operator_token_required');
      for (const [k, p] of passes) if (p.expires <= now) passes.delete(k);
      if (passes.size >= 64) throw Object.assign(new Error('too_many_passes'), { status: 429 });
      const pass = 'mpa1_' + randomBytes(32).toString('hex');
      passes.set(hash(pass), { to, expires: now + PASS_MS, until });
      return { pass, expiresIn: PASS_MS / 1000 };
    },
    usePass(origin: string, pass: unknown) {
      const k = typeof pass === 'string' ? hash(pass) : '', p = passes.get(k), now = Date.now();
      if (!p || p.to !== origin || p.expires <= now || (p.until !== undefined && p.until <= now)) throw new Error('pass_invalid');
      passes.delete(k);
      return openSession(p.until);
    },
    until: (bearer: string) => sessions.get(hash(bearer)) ?? 1, // 1: long over
    // a Bearer value that is a live passkey session
    session(bearer: string) {
      if (!bearer.startsWith('mps1_')) return false;
      const exp = sessions.get(hash(bearer));
      return !!exp && exp > Date.now();
    },
  };
}
