# serve: peer trust, pairing and consent

**Status: PROPOSAL. Needs the repository owner's sign-off before any of section
3 or 4 is built.** Section 2 (the consent gate) is implemented; sections 3 to 6
are design only, and this PR contains no signing, key or pairing code.
Tracking issue: #126 (peer-signed inbound send, pairing on the receiving side,
consent and trust gate on inbound sends). Names below (`white`, `black`, `neo`,
`fixture-node`) are invented.

| Part | State |
|---|---|
| Consent and trust gate, `--require-consent` | implemented, advisory (section 2) |
| Peer-only signed route and `--require-signatures` | proposal (sections 3, 5) |
| Pairing on the receiving side | proposal (section 4) |

## 1. Threat model

Who can reach the port. `maw herdr serve` binds loopback only. Another machine
reaches it only through something the operator set up: the host gateway
(`--engine`), a tunnel, or a reverse proxy on the same box. Whatever the path,
**every connection reaches the server from loopback**, so the server cannot tell
a remote peer from the local operator by address. Anything that must separate
them has to be carried in the request or in the route.

What the operator token grants today. Standalone HTTP needs the private operator
token on every request. It grants everything the API can do: send text into any
agent pane, queue inbox files, wake and launch agents, open terminals. It is one
shared secret per server, not per caller.

- `X-Maw-From: oracle:node` is a header the caller writes. The server uses it as
  a display tag and as an idempotency key. It proves nothing.
- A leaked token is full control; one peer cannot be revoked alone.
- Handing the token to a peer so it can message you gives that peer everything,
  and also lets it drop or forge `X-Maw-From`.

Goal: a peer can send messages (and only that), a human on this machine decides
which peers are allowed, a stolen or replayed request is useless, and revoking
one peer does not touch the others.

Out of scope: a malicious local user on the receiving box (they can read the
files anyway), transport privacy (the tunnel's job), denial of service beyond the
bounds each part states.

## 2. Implemented: the consent gate

`maw herdr serve --require-consent` (default off; with it off nothing changes).
Behaviour, paths checked and limits are in the README section "Consent gate". In
short: every delivery must carry `X-Maw-From: oracle:node` (1..64 of letters,
digits, `.`, `-`, `_` each) and that node must be trusted in the trust file.

1. No `X-Maw-From`: `400 sender_required`. Passing it would be a free bypass.
2. Malformed: `400 invalid_sender`. A duplicated header arrives joined with a
   comma and fails the same check.
3. The node equals this server's own: **no exemption**. The header is an
   unauthenticated claim; anyone can write this server's own name.
4. Trusted (consent entry `peer -> me:hey`, or a pair in either order): delivered.
5. Otherwise: nothing typed, queued or launched; a pending request is written and
   the answer is `202 consent-required`.

Delivery paths: `POST /api/send` (also `inbox:true`), MCP `herdr_send` (the
caller's `X-Maw-From` is forwarded into the internal request), `POST /api/wake`
and MCP `herdr_wake` (every wake, with or without a `task`: `agent start` types a
launch command into a pane), and the `--engine` routes share the same code. WebSocket `send` and `wake` frames and `/ws/pty` (raw keystrokes, with
its ticket) have no sender to attribute, so they are refused while the flag is on.

Files, the ones `maw trust` and `maw consent` use (state dir is `$MAW_HOME`, else
`$MAW_STATE_DIR`, else `~/.maw`; `CONSENT_TRUST_FILE` and `CONSENT_PENDING_DIR`
override):

- `<state>/trust.json`, read only by the server; a missing, oversized or
  malformed file trusts nobody. The server never writes it.
- `<state>/consent-pending/<id>.json`, 0600 in a 0700 directory, atomic write:
  `id, from, to, action:"hey", summary, pinHash, createdAt, expiresAt,
  status:"pending"` plus `target`, `text`, `kind`, `note`. `pinHash` is sha256 of
  the upper-case 6-character PIN, exactly what `maw consent approve` compares.
  Control, format (bidi) and separator characters are replaced by spaces in
  everything a human reads.
- `<state>/consent-pending/<id>.pin`, 0600, the plain PIN. The core plugin never
  deletes a request file, it only rewrites `status`, so the server sweeps, lazily:
  on the next consent request, or the next trusted send (at most every 5 s), not
  at the moment of the decision. A PIN file whose request is no longer live pending
  is deleted, an expired request is deleted, a decided one after an hour. A PIN file
  with no request beside it counts as stale only after 10 s (the request file is
  written first, the PIN second), so a second server sharing the directory cannot
  sweep a PIN being written.

Approval is per node. Approving trusts every later send from that node name, and
the approver sees only the first message, which the record (`target`, `text`,
`note`) shows. Limits: 20 pending, one per declared node, 10 minutes each; at
most 10 slots for nodes the config does not name (`namedPeers`, else the peers in
`peers.json`: the list `/api/config` reports), so one
token holder inventing names cannot starve a configured peer (it can still fill
those 10). A rejected node is not remembered: it can ask again at once and gets a
new request and PIN, so a human who keeps rejecting is asked again; a stated
limit, not handled here. Held and refused attempts are in `/api/feed`.

Honest limits. The gate keys on a claim. Anyone holding the operator token can
write `X-Maw-From: neo:white` for a trusted `white` and pass. It stops honest
peers and mistakes and gives the human a place to say yes; it is not a defence
against a hostile token holder, and with the token shared with peers nothing in
this section changes that. Pre-approval for inbound sends is `maw trust add
<peer> <this node>` (or an approved request); `maw consent trust <peer>` writes
`me -> peer`, the other direction, and does not admit inbound sends.

The PIN problem. `maw consent approve <id> <pin>` needs the plain PIN. In the old
flow the requester made and showed it; here the receiver does, so it sits in the
`.pin` file for the ten minutes the request lives, and the human reads it with
`cat`. `maw consent list` shows no PIN. The intended surface is `maw consent list`
printing it, which needs a change in maw-core-plugin (open question 1).

## 3. Proposal: a peer-only signed route (answers D1, D8)

**Problem.** Today the token is the credential, so a peer holding it can drop or
forge `X-Maw-From` and the server cannot tell it from the operator. A signature
that is only an extra header next to the token proves nothing: the token holder
simply omits it.

**Proposal.** Add a route that only signatures can open, and keep the token off
it:

- `POST /api/peer/send` accepts a v4 signature (3.2) and **never** the operator
  token. It carries the same body as `/api/send` and may do nothing else: no wake,
  no terminal, no MCP, no read other than the read-only federation endpoints
  `/api/peer/federation/status`.
- `POST /api/send` and every other route keep the token and are the operator's.
  With `--require-signatures` (section 5) `/api/send` no longer lets a request
  declare a remote `X-Maw-From` at all: a declared peer is answered
  `403 use_peer_route`.
- The gateway or tunnel exposes only `/api/peer/*` to the other machine. Peers are
  never given the token. This is what makes the signature mean something.

**Body bytes.** The route reads the raw body once (bounded, 64 KiB as today),
hashes those exact bytes, verifies the signature, and only then parses those same
bytes. No second read, no re-serialisation, so the signed bytes and the parsed
bytes are the same.

### 3.1 Key type

Ed25519 through WebCrypto (`crypto.subtle.generateKey("Ed25519", ...)`, `sign`,
`verify`, `importKey`, `exportKey`, `digest`, `getRandomValues`). **Minimum
runtime: Bun 1.4.2**, the version it was verified on (generate, raw 32-byte public
export, PKCS8 export and import, 64-byte signatures, verify). A future change of
the Bun floor must re-run that check. Nothing is hand-rolled and no dependency is
added. One identity keypair per machine. The public key is 32 raw bytes, base64url;
`keyId` is the first 32 hex characters (128 bits) of the sha256 of the public key.
`keyId` identifies a key; a request is verified against the key stored for that
`keyId`, never against a key it carries.

### 3.2 What is signed (v4)

Headers, all required: `X-Maw-From: oracle:node`, `X-Maw-Key-Id` (the sender's),
`X-Maw-Timestamp` (unix seconds), `X-Maw-Nonce` (base64url of exactly 16 random bytes, so exactly 22 characters;
any other length is `400 bad_nonce`),
`X-Maw-Signature-V4` (base64url), `X-Maw-Auth-Version: v4`.

Signed bytes, UTF-8, newline separated (no field can contain a newline):

```
maw-herdr-v4-request
<METHOD, upper-case>
<URL pathname, exactly as received>
<raw query string, exactly as received, empty line if none>
<receiver keyId>
<sender keyId>
<timestamp>
<nonce>
<sha256 of the exact body bytes, hex>
<X-Maw-From value>
```

- **Sender node bound to its key (checked first).** The receiver looks up the key
  by `X-Maw-Key-Id` and then requires that the node in the signed `X-Maw-From`
  **equals the node that key was paired under**; a mismatch is `403
  sender_key_mismatch`. The peer record binds `keyId` to one node name, and pairing
  refuses a key already bound to another node. Without this, any paired peer could
  sign `X-Maw-From: neo:white` with its own valid key and inherit the consent trust
  of `white`. Consent (section 2) is then decided on the verified node only.
- **Receiver keyId, not a node name.** Node names are not unique (they default to
  `local` or the hostname), so a signature bound to a name could be replayed to
  another machine with the same name and an empty nonce cache. The receiver's
  public-key id cannot be shared. The "host the sender dialled" is dropped: behind
  a gateway the server only sees a loopback Host, so it adds nothing.
- **Path and query.** The query is signed byte for byte, so a read-only endpoint
  cannot be re-aimed (`?target=`) by a man in the middle.
- **Body hash** covers `target`, `text`, `attachments`, `inbox` and anything else.
- Header values in the signed text are the received strings, not re-formatted.
- The first line is a domain-separation label. Pairing (section 4) uses a
  different label, so one key never signs bytes valid in both protocols.

### 3.3 Freshness and the nonce cache (D5)

- Accept only `|now - timestamp| <= 120 s` (narrower than the old 300 s).
- The nonce key is `(sender keyId, nonce)`. It is inserted **only after the
  signature verified**, so unsigned traffic cannot fill it.
- Kept for 300 s: the 240 s span in which a request can be accepted (a timestamp
  120 s behind to 120 s ahead) plus a 60 s margin, so an entry never expires while
  its request could still pass. At most 4096 entries in total and
  at most 256 per sender keyId. A sender over its share gets `429
  nonce_quota`; other senders are unaffected, so a paired but hostile peer cannot
  lock the others out. A full cache refuses new requests rather than forget a nonce.
- **Restart and kill.** Two rules, both always on. (1) The start-time floor: a
  timestamp earlier than this process's start time is refused (`clock_behind`,
  naming the offset and `date -u`); a restart can therefore never accept anything
  signed before it. (2) The nonce journal: each accepted nonce is appended to
  `<state>/nonces.journal` (0600) and flushed **before the reply is sent**, and
  read back at start. Rule 2 covers a sender whose clock runs ahead (its timestamp
  can be later than the new start time), and a SIGKILL right after a reply; a once
  per second snapshot would leave exactly that second replayable. An unreadable
  journal is treated as empty and logged; rule 1 still holds. A clock that steps
  backwards on the receiver does not reopen the window: entries expire by a
  monotonic clock, not wall time.

### 3.4 Key identifiers and rotation (D9)

A peer record binds one node name to a `current` key and at most one pending
`next` (each: full `keyId`, public key, `firstSeen`). Rotation, signed by **both**
keys: the peer generates a new key and sends `POST /api/peer/rotate` with a message
`maw-herdr-v4-rotate / peer node / old keyId / new keyId / new public key / receiver
keyId / timestamp` and two Ed25519 signatures over it, one by the OLD key (it is the
peer) and one by the NEW key (it holds the new key). The receiver stores a single
pending rotation per peer, with a 10-minute expiry, and **a pending rotation is not
replaced** by another request while it lives (it can only be rejected by the human
or expire), so a thief holding only the old key cannot overwrite a legitimate
rotation, and cannot make the receiver switch on its own. Nothing changes until a
human on the receiving machine confirms: the human compares the new key's full
fingerprint with the real peer **out of band** (not over the same channel), then
approves with a PIN in the `maw consent` style. A thief who rotates first still
fails that comparison, and the human rejects it; the cost is that the thief can keep
a pending rotation alive and delay the real one by up to 10 minutes per attempt (a
stated limit; the human rejects, then the peer retries). After confirmation `next`
becomes `current` and the old `keyId` is refused. A changed key that arrives any
other way is refused and logged. A lost key is `maw peers forget <peer>` plus a
re-pair. Revocation of a stolen key is the same `forget`, effective when the human
runs it. Keys are always compared by full `keyId` (128 bits) or the full public key;
the word fingerprint shown to humans is a display of the same hash and never the
thing a program compares.

## 4. Proposal: pairing on the receiving side (answers D2, D7)

A key is learned only here. No route accepts a new key without a code a human
created on this machine.

1. On the receiving machine a human creates a code: **12 characters** from the
   32-letter PIN alphabet (60 bits), expiry 2 minutes, single use. It is stored
   hashed (`<state>/pair-codes.json`, 0600, atomic) and shown only on the receiving
   terminal, together with this machine's `keyId` and its 4-word fingerprint. No
   API returns it and nothing logs it.
2. The human passes the code and the receiver's fingerprint to the other side out
   of band (voice, chat with the person).
3. The peer sends `POST /api/pair` with its node name, public key and a proof. The
   proof is **not** a signature over the code (a signature over a low-entropy
   secret under a key the attacker can see is an offline guessing oracle). It is an
   HMAC-SHA256 whose key is the code, over `maw-herdr-v4-pair / peer node /
   peer public key / receiver keyId`, plus an Ed25519 signature over the same
   bytes (proof of key possession). Using the code only as an HMAC key means an
   observer learns a verifier for a 60-bit secret at 2-minute lifetime and one use;
   see the guess cost below.
4. The receiver checks the HMAC against its live code, then answers with its public
   key and an HMAC over `maw-herdr-v4-pair-reply / receiver public key / peer
   public key / peer node` under the same code. The peer **verifies that reply
   before it pins the receiver's key**. A man in the middle that holds no code
   cannot produce it, so it cannot make the peer pin a wrong key.
5. Both sides show the same 4-word fingerprint of the two public keys; the humans
   may compare it. This is the check that covers the case of a recorded code.
6. Pairing alone grants nothing: the peer is signature-identified, and delivery is
   still decided by consent (section 2).

Guess cost. Wrong codes are not capped by killing the code (that would let anyone
who can reach the port burn the budget and block pairing for the human). Instead
the code is long and the wrong-code path is slow: a proof with a wrong code is
answered after a fixed 1 s delay, at most 16 such answers wait at once, and a
request with the **right** code is never delayed or counted. Online guessing is at
most 16 per second for the 2 minutes a code lives, 1920 guesses, so a probability of
about 1920 / 2^60 = 1.7e-15 per code. An 8-character code (2^40, about 1.1e12) was
rejected: cheap to brute force offline from one captured proof (minutes on a GPU).
Offline: an observer of one exchange has the 2 minutes of one use; 2^60 HMAC-SHA256
is far beyond that, and after expiry the code is worthless.

**Unauthenticated `/api/pair` and the AGENTS rule.** AGENTS.md requires the
operator token for standalone HTTP even on loopback. `/api/pair` cannot require it
(the peer has no token). Reconciliation: `/api/pair` is mounted only while a code
is live (otherwise `404`, like any unknown path), only on the peer listener or
route set (section 3), accepts only POST with a 4 KiB body, does one write to
`pair-codes.json`, and never touches panes. This is an explicit, owner-approved
exception, not a general relaxation; the owner signs it off with this document.

**Rate limiting behind a tunnel.** The source address is always loopback, so a
per-address limit does nothing and none is used. What limits: the code itself
(2 minutes, single use, whatever the source), the 1 s wrong-code delay with at most
16 waiting (answers beyond that get `429` at once and cost the attacker nothing
but also gain nothing), a 4 KiB body cap, and one live code at a time. Because a
right code is never throttled or counted, an attacker who floods the port cannot
stop the human's own pairing; at worst the human's request waits behind the flood
for the connection slots the server already bounds (64 requests). Attempt state is
kept in memory under one lock, not read-modify-write on a file. When a tunnel
forwards a client address header, it is recorded for the human, never used for
limiting.

## 5. Downgrade and `--require-signatures` (answers D6)

- A flag `--require-signatures` (name open) makes signatures mandatory:
  - `POST /api/send` refuses any request that declares a remote `X-Maw-From`
    (`403 use_peer_route`); only `/api/peer/*` carries peers.
  - A node with an existing trust entry (from `maw consent approve`, `maw trust
    add` or `maw consent trust`) but **no stored key** is not delivered at all
    until it pairs: `401 pairing_required` with the pairing command. Old trust
    entries therefore cannot be used by anyone who merely claims the name.
  - A node with a stored key must sign: an unsigned request claiming it is
    `401 signature_required`.
- Without the flag, behaviour stays as section 2 (advisory); turning any flag off
  restores today's behaviour and no data migrates.
- Rolling the server back leaves extra `peers.json` fields that old readers ignore;
  the consent files keep their existing formats, so `maw consent` keeps working.
- A new sender talking to an old server sends extra headers it ignores. That is a
  silent downgrade the sender cannot see, so the sender asks `GET
  /api/peer/identity` (returns the receiver's keyId and `v4`) first and refuses to
  send unsigned to a peer it has a key for.

## 6. Logging and errors

Never logged: the operator token, PINs, pairing codes, private keys, signatures,
nonces. At most keyId, node name and the decision. Every refusal ends with a
command that fixes it, real values substituted (a clock-skew error shows the
offset and `date -u`; `signature_required` shows the pairing command).

## 7. Open questions for the owner

1. Where should the receiver's PIN be readable? Today a 0600 `<id>.pin`, because
   `maw consent list` shows none. Options: print it in `maw consent list` from the
   sidecar; add a plain field to the request JSON (old code ignores unknown
   fields); or drop the PIN for local approval.
2. Per-node or per-oracle consent? The trust file keys by node.
3. Should `--require-consent` become the default once signatures land?
4. Name and home of verification and pairing: `--peer-signatures` /
   `--require-signatures` and `maw pair` in maw-core-plugin versus a `maw herdr`
   verb.
5. Does approving action `hey` also cover `inbox:true`? The gate treats them the
   same; `team-invite` and `plugin-install` are not gated here.
6. `--engine` has no token and delegates remote auth to the gateway: should the
   gate apply there (it does today), and should the gateway forward the signature
   headers untouched and expose only `/api/peer/*`?
7. Limits: pending 20 (10 for unnamed nodes), lifetime 10 minutes, nonce cache
   4096 / 256 per sender, window 120 s.
8. Ed25519 is verified on Bun 1.4.2; is that the floor, or is an ECDSA P-256
   fallback wanted for older runtimes?
9. Sign-off on the single unauthenticated exception, `/api/pair` (section 4).
10. May approval ever happen from the dashboard? The stance today (human at the
    receiving terminal) keeps the PIN out of the browser. The flag also disables the
    dashboard's own send and terminal, which may need a decision.
