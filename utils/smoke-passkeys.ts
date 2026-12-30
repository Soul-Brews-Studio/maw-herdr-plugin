// Passkeys (mod.passkeys.ts) against a software authenticator: a real P-256 key, real CBOR, real signatures.
//   bun utils/smoke-passkeys.ts
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPasskeys, decodeCBOR } from '../src/serve/bun/mod.passkeys.ts';

let failed = 0;
const check = (name: string, ok: boolean) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed++; };
const throws = (name: string, fn: () => unknown, code: string) => {
  try { fn(); check(`${name} (expected ${code})`, false); }
  catch (e) { check(`${name} -> ${(e as Error).message}`, (e as Error).message === code); }
};

// minimal CBOR encoder for the test authenticator
const head = (major: number, n: number) => n < 24 ? [major << 5 | n] : n < 256 ? [major << 5 | 24, n] : [major << 5 | 25, n >> 8, n & 255];
function cbor(v: unknown): number[] {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const b = [...new TextEncoder().encode(v)]; return [...head(3, b.length), ...b]; }
  if (v instanceof Uint8Array) return [...head(2, v.length), ...v];
  if (v instanceof Map) return [...head(5, v.size), ...[...v].flatMap(([k, x]) => [...cbor(k), ...cbor(x)])];
  throw new Error('enc');
}
const b64u = (b: Uint8Array | Buffer) => Buffer.from(b).toString('base64url');
const sha = (s: Uint8Array | string) => createHash('sha256').update(s).digest();

const origin = 'https://god.buildwithoracle.com';
const rpId = 'god.buildwithoracle.com';
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
const credId = new Uint8Array(sha('cred-1').subarray(0, 16));
let counter = 0;
const authData = (flags: number, attested: boolean, rp = rpId) => {
  const parts = [sha(rp), Buffer.from([flags]), Buffer.from([0, 0, 0, counter])];
  if (attested) {
    const cose = new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))]]);
    parts.push(Buffer.alloc(16), Buffer.from([0, credId.length]), Buffer.from(credId), Buffer.from(cbor(cose)));
  }
  return Buffer.concat(parts);
};
const client = (type: string, challenge: string, o = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: o }));

const dir = mkdtempSync(join(tmpdir(), 'passkeys-'));
const file = join(dir, 'token.passkeys.json');
const pk = createPasskeys(file), beside = createPasskeys(file); // a second server with the same key file

check('CBOR round trip', (decodeCBOR(new Uint8Array(cbor(new Map([['a', 1]])))).value as Map<string, number>).get('a') === 1);
check('no passkeys: login options carry no challenge', pk.loginOptions(origin).challenge === '' && pk.count(origin) === 0);

// register
const ro = pk.registerOptions(origin);
check('register options: rp id is the dashboard host, UV required', ro.rp.id === rpId && ro.authenticatorSelection.userVerification === 'required');
counter = 0;
const attestation = (flags: number, challenge: string, o = origin) => ({ id: b64u(credId), response: {
  clientDataJSON: b64u(client('webauthn.create', challenge, o)),
  attestationObject: b64u(Buffer.from(cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData(flags, true))]])))) } });
throws('register without user verification', () => pk.registerVerify(origin, attestation(0x41, pk.registerOptions(origin).challenge), 't'), 'user_not_verified');
throws('register from another origin', () => pk.registerVerify(origin, attestation(0x45, pk.registerOptions(origin).challenge, 'https://evil.example'), 't'), 'origin_mismatch');
throws('register with a made-up challenge', () => pk.registerVerify(origin, attestation(0x45, 'AAAA'), 't'), 'challenge_invalid');
const reg = pk.registerVerify(origin, attestation(0x45, ro.challenge), 'test');
check('register verifies and stores', reg.ok === true && pk.count(origin) === 1);
check('a second server on the same key file sees it without a restart', beside.loginOptions(origin).allowCredentials.length === 1);
check('stored 0600', (statSync(file).mode & 0o777) === 0o600);
throws('a challenge is single use', () => pk.registerVerify(origin, attestation(0x45, ro.challenge), 't'), 'challenge_invalid');

// login
const assertion = (challenge: string, o = origin, flags = 0x05, signWith = privateKey) => {
  counter++;
  const ad = authData(flags, false);
  const cd = client('webauthn.get', challenge, o);
  return { id: b64u(credId), response: { clientDataJSON: b64u(cd), authenticatorData: b64u(ad),
    signature: b64u(sign('sha256', Buffer.concat([ad, sha(cd)]), { key: signWith, dsaEncoding: 'der' })) } };
};
const lo = pk.loginOptions(origin);
check('login options list the passkey', lo.allowCredentials.length === 1 && lo.challenge.length > 20);
const out = pk.loginVerify(origin, assertion(lo.challenge));
check('login verifies and mints a session', /^mps1_[0-9a-f]{64}$/.test(out.token) && pk.session(out.token));
check('a made-up session is refused', !pk.session('mps1_' + '0'.repeat(64)) && !pk.session(out.token.slice(0, -1) + 'x'));
check('a session makes a pass', pk.usePass('https://a.example', pk.makePass('https://a.example', out.token).pass).expiresIn > 0);
throws('a session that is gone makes no pass', () => pk.makePass('https://a.example', 'mps1_' + '0'.repeat(64)), 'operator_token_required');
const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
throws('login signed by another key', () => pk.loginVerify(origin, assertion(pk.loginOptions(origin).challenge, origin, 0x05, other)), 'bad_signature');
throws('login without user verification', () => pk.loginVerify(origin, assertion(pk.loginOptions(origin).challenge, origin, 0x01)), 'user_not_verified');
counter = 0; // replay: the stored counter is 1, this one comes back as 1
throws('login with a counter that went back', () => pk.loginVerify(origin, assertion(pk.loginOptions(origin).challenge)), 'sign_count_replay');
counter = 10;
throws('login on another dashboard (other rp id)', () => pk.loginVerify('https://village.buildwithoracle.com', assertion(pk.loginOptions(origin).challenge)), 'unknown_passkey');

// survives a restart
const again = createPasskeys(file);
check('passkey survives a restart (sessions do not)', again.count(origin) === 1 && !again.session(out.token));
const lo2 = again.loginOptions(origin);
check('login after restart', /^mps1_/.test(again.loginVerify(origin, assertion(lo2.challenge)).token));

console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
