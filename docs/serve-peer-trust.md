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
caller's `X-Maw-From` is forwarded into the internal request only while the flag
is on, so with it off MCP sends keep their old tag), `POST /api/wake`
and MCP `herdr_wake` (every wake, with or without a `task`: `agent start` types a
launch command into a pane), and the `--engine` routes share the same code.
WebSocket `send` and `wake` frames and `/ws/pty` (raw keystrokes, with its ticket)
have no sender to attribute, so they are refused while the flag is on.

Files, the ones `maw trust` and `maw consent` use (state dir is `$MAW_HOME`, else
`$MAW_STATE_DIR`, else `~/.maw`, in that order; `CONSENT_TRUST_FILE` and `CONSENT_PENDING_DIR`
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
  is deleted, an expired request is deleted, a decided one after an hour. A pending
  request whose PIN file is missing (a crash between the two writes) can never be
  approved: it is deleted once 10 s old, and a node asking again meanwhile gets a
  new request. A PIN file
  with no request beside it counts as stale only after 10 s (the request file is
  written first, the PIN second), so a second server sharing the directory cannot
  sweep a PIN being written.

Approval is per node. Approving trusts every later send **and wake** from that node
name; a held send and a held wake are separate requests, either one approved trusts
the node for both. The approver sees only the first message, which the record
(`target`, `text`, `note`) shows. Limits: 20 pending, one per declared node and
kind, 10 minutes each; at
most 10 slots for nodes the config does not name (`namedPeers`, else the peers in
`peers.json`: the list `/api/config` reports), so one
token holder inventing names cannot starve a configured peer (it can still fill
those 10). A rejected node is not remembered: it can ask again at once and gets a
new request and PIN, so a human who keeps rejecting is asked again; a stated
limit, not handled here. Held and refused HTTP and MCP attempts are in `/api/feed`; the refused WebSocket
frames and terminal leave no entry.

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

## 3. Proposal: a peer-only signed route

**Problem.** Today the token is the credential, so a peer holding it can drop or
forge `X-Maw-From` and the server cannot tell it from the operator. A signature
that is only an extra header next to the token proves nothing: the token holder
simply omits it.

**Proposal.** Add routes that only signatures (or, for pairing, a live code) can
open, and keep the token off them. This is the one list of routes a remote machine
may reach; nothing else is ever exposed to it:

| Route | Authenticated by | Does | Mounted |
|---|---|---|---|
| `POST /api/peer/send` | v4 signature (3.2), never the token | same body as `/api/send`; nothing else | with `--peer-signatures` |
| `GET /api/peer/federation/status` | v4 signature | the read-only federation status | same |
| `POST /api/peer/rotate` | signatures of the old and the new key (3.4) | queue one key rotation for a human | same |
| `GET /api/peer/identity` | **none** (public) | this server's `keyId` and `v4` | same |
| `POST /api/pair` | **none**, a live pairing code (section 4) | pair a new peer | only while a code is live; `404` otherwise |

- Two routes are unauthenticated: `/api/peer/identity` (returns only a public key id
  and a version string) and `/api/pair` (section 4). Both need the owner's
  sign-off (open question 9).
- `POST /api/send` and every other route keep the token and are the operator's.
  With `--require-signatures` (section 5) `/api/send` no longer lets a request
  declare a remote `X-Maw-From`: `403 use_peer_route`.
- **What the gateway or tunnel must expose** to the other machine: exactly the
  five routes above, and `/api/pair` only while a pairing is under way (the server
  answers `404` for it otherwise, so exposing it permanently costs nothing, but the
  gateway may also open it only on request). It must forward headers and the raw
  body untouched. Peers are never given the token. Pairing cannot work if the
  gateway hides `/api/pair`, and nothing else is needed for it.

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
`X-Maw-Timestamp` (unix seconds), `X-Maw-Nonce` (base64url of exactly 16 random
bytes, so exactly 22 characters; any other length is `400 bad_nonce`),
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
- **Path and query.** The query is signed byte for byte, so a read-only route
  cannot be re-aimed (`?target=`) by a man in the middle.
- **Body hash** covers `target`, `text`, `attachments`, `inbox` and anything else.
- Header values in the signed text are the received strings, not re-formatted.
- The first line is a domain-separation label. Pairing (section 4) and rotation
  (3.4) use different labels, so one key never signs bytes valid in two protocols.

### 3.3 Freshness and the nonce cache

- Accept only `|now - timestamp| <= 120 s` (narrower than the old 300 s).
- The nonce key is `(sender keyId, nonce)`. It is inserted **only after the
  signature verified**, so unsigned traffic cannot fill it.
- Kept for 300 s: the 240 s span in which a request can be accepted (a timestamp
  120 s behind to 120 s ahead) plus a 60 s margin, so an entry never expires while
  its request could still pass. At most 4096 entries in total and at most 256 per
  sender keyId. A sender over its share gets `429 nonce_quota`; other senders are
  unaffected, so a paired but hostile peer cannot lock the others out. A full cache
  refuses new requests rather than forget a nonce.
- **Restart and kill.** Two rules, both always on.
  1. The start-time floor: a timestamp earlier than this process's start time is
     refused (`clock_behind`, naming the offset and `date -u`); a restart can
     therefore never accept anything signed before it.
  2. The nonce journal `<state>/nonces.journal` (0600), one line per accepted
     nonce (`keyId`, nonce, expiry). It covers a sender whose clock runs ahead (its
     timestamp can be later than the new start time) and a SIGKILL right after a
     reply; a periodic snapshot would leave exactly that interval replayable.
- **Journal behaviour.**
  - Written and flushed **before** the request is delivered or answered. If the
    write fails the request is refused (`503 nonce_journal_unwritable`) and nothing
    is delivered.
  - Growth is bounded: the journal holds at most the 4096 live entries. It is
    appended to, and rewritten without expired entries (temp file, flush, atomic
    rename) at start, and whenever it holds twice as many lines as live entries.
  - At start it is read back. If it is unreadable, or its last line is truncated
    or does not parse, the server does **not** accept on a guess: it moves the file
    aside (`nonces.journal.bad-<time>`, never deleted), starts a new journal, and
    refuses every signed request with `503 nonce_journal_recovering` for 300 s
    (the retention span), after which every nonce it could have lost has expired and
    rule 1 covers the rest. The refusal is logged with that file name.
  - A clock that steps backwards on the receiver does not reopen the window:
    entries expire by a monotonic clock, not wall time.

### 3.4 Key identifiers and rotation

A peer record binds one node name to a `current` key and at most one pending
`next` (each: full `keyId`, public key, `firstSeen`).

Rotation is signed by **both** keys. The peer generates a new key and sends `POST
/api/peer/rotate` with the message

```
maw-herdr-v4-rotate
<peer node>
<old keyId>
<new keyId>
<new public key>
<receiver keyId>
<timestamp>
<nonce, 22 characters>
```

and two Ed25519 signatures over it, one by the OLD key (it is the peer) and one by
the NEW key (it holds the new key). The message carries a nonce and a timestamp and
is held to the same 120 s window, the same nonce cache and the same journal as any
signed request, so a captured rotation cannot be replayed. A rotation the human
rejects is also remembered: the same new `keyId` is refused for the next hour, so
re-sending (or replaying) it cannot re-queue it, and a new attempt needs a new key.

The receiver stores a single pending rotation per peer with a 10-minute expiry, and
**a pending rotation is not replaced** by another request while it lives (only the
human rejecting it, or expiry, frees the slot), so a thief holding only the old key
cannot overwrite a legitimate rotation and cannot make the receiver switch on its
own. Nothing changes until a human on the receiving machine confirms: they compare
the new key's full fingerprint with the real peer **out of band** (not over the same
channel), then approve with a PIN in the `maw consent` style. A thief who rotates
first fails that comparison and the human rejects it; the cost is that the thief can
keep a pending rotation alive and delay the real one by up to 10 minutes per attempt
(a stated limit: the human rejects, then the peer retries with a fresh key).

After confirmation `next` becomes `current` and the old `keyId` is refused. A
changed key that arrives any other way is refused and logged. A lost key is `maw
peers forget <peer>` plus a re-pair. Revocation of a stolen key is the same
`forget`, effective when the human runs it. Keys are always compared by full `keyId`
(128 bits) or the full public key; the word fingerprint shown to humans is a display
of the same hash and never the thing a program compares.

## 4. Proposal: pairing on the receiving side

A key is learned only here. No route accepts a new key without a code a human
created on this machine.

1. On the receiving machine a human creates a code **for one named node**
   (`maw pair <node>`, name open): **12 characters** from the 32-letter PIN alphabet
   (60 bits), expiry 2 minutes, single use, one live code at a time. The code is
   used as an HMAC key (step 3), so it cannot be stored hashed: it is stored **as
   is** in `<state>/pair-codes.json` (0600, atomic, directory 0700) together with the
   node name and expiry, and deleted when it is used or expires (the file is also
   swept at start). It is shown only on the receiving terminal, with this machine's
   `keyId` and its fingerprint. No API returns it and nothing logs it. Anyone who
   can read that file already controls the box (section 1).
2. The human passes the code and the receiver's fingerprint to the other side out
   of band (voice, or chat with the person).
3. The peer sends `POST /api/pair` with its node name, public key and a proof. The
   node name must equal the one the code was issued for, otherwise the attempt is a
   wrong code. The proof is **not** a signature over the code (a signature over a
   low-entropy secret under a key the attacker can see is an offline guessing
   oracle). It is an HMAC-SHA256 keyed by the code, over `maw-herdr-v4-pair / peer
   node / peer public key / receiver keyId`, plus an Ed25519 signature over the same
   bytes (proof the peer holds the private key). An observer thus learns a verifier
   for a 60-bit secret that lives 2 minutes and works once; see the guess cost below.
4. The receiver checks the HMAC against its live code, then answers with its public
   key and an HMAC over `maw-herdr-v4-pair-reply / receiver public key / peer public
   key / peer node` under the same code. The peer **verifies that reply before it
   pins the receiver's key**. A man in the middle that holds no code cannot produce
   it, so it cannot make the peer pin a wrong key.
5. **Fingerprint comparison is mandatory.** Both sides show the same fingerprint of
   the two public keys, and the stored peer stays `unconfirmed` and unusable (every
   signature from it is refused) until the human on **each** machine has confirmed
   that the fingerprints match, over a channel that is not the pairing channel. This
   is the check that covers a code that was observed or recorded.
6. Pairing alone grants nothing: the peer is signature-identified, and delivery is
   still decided by consent (section 2).

**One name, one key.** Pairing never replaces a key. If the node name already has a
stored key, or already has a trust entry (`maw trust add`, `maw consent approve`),
pairing a **new** key under that name is refused: with a stored key, only a rotation
signed by the old key (3.4) changes it; with a trust entry and no key (trust that
predates signatures) the human must create the code with an explicit
`--bind-existing-trust` and the confirmation in step 5 states that this name already
has trust. A key already bound to another node is refused at any time.

**Guess cost.** Wrong codes are not capped by killing the code (that would let anyone
who can reach the port burn a budget and block the human's pairing). Instead the
code is long and the wrong-code path is slow: a proof with a wrong code is answered
after a fixed 1 s delay, at most 16 such answers wait at once, and a request with the
**right** code is never delayed or counted. Online guessing is therefore at most 16
per second for the 2 minutes a code lives, 1920 guesses, a probability of about
1920 / 2^60 = 1.7e-15 per code. An 8-character code (2^40, about 1.1e12) was
rejected: cheap to brute force offline from one captured proof (minutes on a GPU).
Offline: an observer of one exchange has the 2 minutes of one use; 2^60 HMAC-SHA256
is far beyond that, and after expiry the code is worthless.

**Unauthenticated `/api/pair` and the AGENTS rule.** AGENTS.md requires the operator
token for standalone HTTP even on loopback. `/api/pair` (and the public
`/api/peer/identity`) cannot require it, because the peer has no token. Reconciliation:
`/api/pair` is mounted only while a code is live (`404` otherwise, like any unknown
path), accepts only POST with a 4 KiB body, does one write to `pair-codes.json` per
attempt that reaches the code check, and never touches panes. `/api/peer/identity`
returns a public key id and a version, nothing else. These are explicit exceptions,
not a general relaxation; the owner signs them off with this document.

**Flooding `/api/pair`, honestly.** The server as built answers `503 server_busy`
once 64 requests are live, so a flood of slow requests to any route, `/api/pair`
included, can fill those slots and the human's own pairing request can get that 503.
An address limit does not help (every source is loopback behind a tunnel). Proposal:
`/api/pair` gets its own small budget that is checked **before** it can use a
general slot: at most 4 live pairing requests, a 4 KiB body, a 3 s deadline to
receive the whole body, and over-budget requests refused at once with `429`. A
flood can then no longer starve the other routes, and cannot exhaust the 64 slots
through this route. What remains possible: an attacker who can reach the route can
keep the 4 pairing slots busy (re-opening each 3 s) and delay the human's pairing;
that is bounded by the 2-minute code (the human makes a new one), by the route
being unmounted when no code is live, and by the gateway being able to open the
route only for the peer's address when a pairing is under way. It is not prevented.

## 5. Downgrade and `--require-signatures`

- A flag `--require-signatures` (name open) makes signatures mandatory:
  - `POST /api/send` refuses any request that declares a remote `X-Maw-From`
    (`403 use_peer_route`); only `/api/peer/*` carries peers.
  - A node with an existing trust entry (from `maw consent approve`, `maw trust
    add` or `maw consent trust`) but **no stored key** is not delivered at all
    until it pairs: `401 pairing_required` with the pairing command. Old trust
    entries therefore cannot be used by anyone who merely claims the name.
  - A node with a stored key must sign: an unsigned request claiming it is
    `401 signature_required`.
- **The owner on the same box.** Under this flag `/api/send` is the operator's
  route and peers never hold the token, so an operator send there carries either no
  `X-Maw-From` or this server's own node (`operator:<this node>`), and is delivered
  without a consent request: the token already means "the operator". The consent
  gate then applies to `/api/peer/send` only, on the verified node. The hint printed
  by today's unsigned-mode gate (`operator:cli-<node>` plus `maw trust add`) is for
  section 2 only; under this flag it would be refused as a remote declaration, and
  the error says to drop the header or use this node's own name.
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
   headers untouched and expose only the five peer routes of section 3?
7. Limits: pending 20 (10 for unnamed nodes), lifetime 10 minutes, nonce cache
   4096 / 256 per sender, window 120 s, pairing budget 4 / 4 KiB / 3 s.
8. Ed25519 is verified on Bun 1.4.2; is that the floor, or is an ECDSA P-256
   fallback wanted for older runtimes?
9. Sign-off on the peer route set of section 3: the five routes, and in particular
   the two unauthenticated ones, `POST /api/pair` (while a code is live) and `GET
   /api/peer/identity`, and on the no-token rule for `/api/peer/*`.
10. May approval ever happen from the dashboard? The stance today (human at the
    receiving terminal) keeps the PIN out of the browser. The flag also disables the
    dashboard's own send and terminal, which may need a decision.
