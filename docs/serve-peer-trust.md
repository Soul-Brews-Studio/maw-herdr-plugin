# serve: peer trust, pairing and consent

Status: design, with one part implemented. Tracking issue: #126 (three linked
gaps: peer-signed inbound send, pairing on the receiving side, consent and trust
gate on inbound sends). Names below (`white`, `black`, `neo`, `fixture-node`) are
invented.

| Part | State |
|---|---|
| Consent and trust gate, `--require-consent` | implemented, advisory (section 2) |
| Peer identity and signed requests | design only (section 3) |
| Pairing on the receiving side | design only (section 3.4) |

## 1. Threat model

Who can reach the port. `maw herdr serve` binds loopback only (`--listen` must be
a loopback address). Another machine reaches it only through something the
operator set up: the host gateway (`--engine`), a tunnel, or a reverse proxy on
the same box. Everything below assumes such a path exists, because federation
needs one.

What the operator token grants today. Standalone HTTP needs the private operator
token on every request. Holding it grants everything the API can do: send text
into any agent pane, queue inbox files, wake and launch agents, open terminals.
It is one shared secret per server, not per caller. So today another machine can
send only if it holds that same secret, and then it is indistinguishable from
the operator:

- `X-Maw-From: oracle:node` is a header the caller writes. The server uses it
  as a display tag (`[node:oracle] text`) and as an idempotency key. It proves
  nothing. Anyone with the token can claim to be any peer.
- A leaked token is full control, and there is no way to revoke one peer.
- Handing the token to a peer so it can message you gives that peer everything.

What we want: a peer can send messages (and only that) to this machine, a human
on this machine decides which peers are allowed, a stolen or replayed request is
useless, and revoking one peer does not touch the others.

Out of scope: a malicious local user on the receiving box (they can read the
files anyway), transport privacy (the tunnel's job), and denial of service
beyond the bounds each part states.

## 2. What is implemented: the consent gate

`maw herdr serve --require-consent` (default off; with it off behaviour is
unchanged).

When on, `POST /api/send` (normal and `inbox:true`) looks at `X-Maw-From`:

1. Absent or empty: a local operator send. Not gated.
2. Present but not `oracle:node` with each part 1..64 of letters, digits, `.`,
   `-`, `_`: `400 invalid_sender`. Nothing is written.
3. The node equals this server's own node: not gated.
4. The node is trusted in the trust file: delivered exactly as before.
5. Otherwise: nothing is typed or queued. A pending request is written and the
   answer is `202`:
   `{"ok":false,"state":"consent-required","requestId":"<id>","approve":"maw consent approve <id> <pin>","detail":"..."}`.
   `<pin>` is literal: the PIN is never in the response.

The same peer asking again while its request is alive gets the same request id
(no second request, no new PIN). At most 20 live requests exist at once; the 21st
distinct peer gets `429 consent_capacity_reached` with the hint `maw consent list`.
A request expires after 10 minutes and is swept (with its PIN file) the next
time a request is made.

Files. They are the ones `maw trust` and `maw consent` use, resolved the same
way (state dir is `$MAW_HOME`, else `$MAW_STATE_DIR`, else `~/.maw`;
`CONSENT_TRUST_FILE` and `CONSENT_PENDING_DIR` override):

- `<state>/trust.json`, read only by the server. Trusted means a consent entry
  `peer->me:hey` (`{"trust":{"white→fixture-node:hey":{from,to,action,...}}}`)
  or a pair `{sender,target}` naming the peer and this node in either order
  (array form or the `pairs` list). A missing, oversized or malformed file
  trusts nobody. The server never writes this file; a human approves with the CLI.
- `<state>/consent-pending/<id>.json`, mode 0600 in a 0700 directory, written
  atomically (temp file with `wx`, then rename): `id, from, to, action:"hey",
  summary, pinHash, createdAt, expiresAt, status:"pending"`. `from` is the
  declared node, `to` this node. `pinHash` is sha256 of the upper-case 6-character
  PIN (alphabet without 0, O, 1, I), exactly what `maw consent approve` compares.
  `summary` is `hey <target>: "<first 120 chars>"` with control characters
  replaced by spaces, because the human reads it in a terminal.
- `<state>/consent-pending/<id>.pin`, mode 0600: the plaintext PIN.

The PIN problem, plainly. `maw consent approve <id> <pin>` needs the plaintext
PIN, and in the old flow the requester generated it and showed it. Here the
receiver generates it, so something on the receiving machine must hold it. Today
`maw consent list` prints id, from, to, action, status and summary, not a PIN, so
the server stores the PIN in the `.pin` sidecar (the CLI only reads `.json`) and
the human has to `cat` it. This is a gap: the intended surface is `maw consent
list` showing the PIN, which needs a change in maw-core-plugin. Until then the
PIN is never returned or logged, but it is plaintext on disk at 0600. See open
question 1.

Limits, stated honestly. The gate keys on the declared sender, which is
unauthenticated. Anyone holding the operator token can write
`X-Maw-From: trusted-peer:white` and pass. So today the gate is advisory: it
stops mistakes and unfamiliar well-behaved peers, and gives the human a place to
say yes, but it is not a defence against a hostile token holder. It becomes
real once section 3 binds the sender to a key. It also trusts per node (the part
after the colon), not per oracle. Sends with no `X-Maw-From` are never gated.

## 3. Design: peer identity and signed inbound send

### 3.1 Why not the old v3 scheme as is

Old maw-js signs with HMAC-SHA256 over `METHOD:PATH:TIMESTAMP:BODY_SHA256:FROM`
with a per-peer key, headers `X-Maw-From`, `X-Maw-Signature-V3`,
`X-Maw-Timestamp`, `X-Maw-Auth-Version: v3`, and a plus or minus 5 minute
window. Reused: the signed fields (method, path without query, timestamp, body
hash, from), the header family, the 300 s window, the mandatory body hash.

Not sound, so changed:

- HMAC is symmetric. The old node published its HMAC secret as its "pubkey"
  (`/api/identity`), so anyone who learns the "public" key can sign as that
  peer, and a verifier holds the signing secret. Use an asymmetric signature.
- There is no nonce, so any captured request can be replayed inside the window.
  Add one.
- The old consent `from` was unauthenticated by design (the PIN carried all the
  trust). Keep the PIN as the human check, but bind later requests to a key.
- Trust on first use of a key announced over the same channel is weak; here a
  key is learned only through pairing (3.4).

### 3.2 Key type

Ed25519 through WebCrypto (`crypto.subtle.generateKey("Ed25519", ...)`, `sign`,
`verify`), available in Bun with no dependency. Nothing is hand-rolled: only
`generateKey`, `exportKey`, `importKey`, `sign`, `verify`, `digest` and
`getRandomValues`. Each machine has one identity keypair. The public key is 32
raw bytes, base64url; the `keyId` is the first 16 hex characters of the sha256
of the public key (for display and logs, never trusted alone).

### 3.3 What is signed

Headers (all required when a signature is present):

```
X-Maw-From: oracle:node          declared sender (as today)
X-Maw-Key-Id: <keyId>
X-Maw-Timestamp: <unix seconds>
X-Maw-Nonce: <base64url of 16 random bytes>
X-Maw-Signature-V4: <base64url Ed25519 signature>
X-Maw-Auth-Version: v4
```

Signed bytes (UTF-8, newline separated so no field can bleed into another):

```
maw-herdr-v4
<METHOD, upper-case>
<path: URL pathname, no query or fragment>
<host the sender dialled>
<timestamp>
<nonce>
<sha256 of the raw body bytes, hex>
<X-Maw-From value>
<receiving server's node name>
```

Including the host and the receiver's node stops a signature made for one
machine being replayed at another. The body hash covers `target`, `text`,
attachments and `inbox`, so none can be swapped.

Replay. Accept only if `|now - timestamp| <= 300 s`, the signature verifies
against the key stored for the declared node, and `(keyId, nonce)` has not been
seen. The server keeps seen nonces in memory for 600 s (twice the window),
bounded (for example 10 000 entries; when full it refuses new requests with 429
rather than forget a nonce). A restart empties the memory, so after a restart
the server also refuses any timestamp older than its own start time minus 5 s.
Clock skew beyond the window fails with a message naming the offset and the fix.

### 3.4 Pairing, receiving side

A key is learned only here. No endpoint accepts a new key without a code a human
created on this machine.

1. On the receiving machine a human creates a code (verb name is open question
   4): 8 characters from the PIN alphabet, expiry 2 minutes, single use, 5 wrong
   attempts and it dies. It is stored hashed (`<state>/pair-codes.json`, 0600,
   atomic) and shown only on the terminal of the receiving machine. No API
   returns it and nothing logs it.
2. The human passes it to the other side out of band.
3. The peer submits its node name, public key and a signature over the code and
   both names (proof it holds the private key) to `POST /api/pair`. This is the
   only unauthenticated write. It is rate-limited (per source address and
   globally), and a wrong code counts against that code's attempts.
4. On success the server stores the peer in the peer store and answers with its
   own public key, so the peer can pin the receiver too (pairing is mutual).
5. Pairing alone grants nothing: a paired peer is signature-identified, and
   whether its messages are delivered is still decided by consent (3.5).

Where things live (files 0600, directories 0700, atomic writes, symlinks not
followed, a malformed file refused and never overwritten):

| File | Holds |
|---|---|
| `<state>/identity/ed25519.key` | this machine's private key (PKCS8, base64url) |
| `<state>/identity/ed25519.pub` | its public key |
| `<state>/peers.json` | the existing store; each peer's `pubkey` and `pubkeyFirstSeen` fields (already in maw-core-plugin's shape), plus `keyId` |
| `<state>/pair-codes.json` | hashed live codes, expiry, attempts |
| `<state>/trust.json`, `<state>/consent-pending/` | as in section 2 |

Rotation and revocation: `maw peers forget <peer>` removes the key and the peer
must re-pair. A changed key for a known peer is refused, never silently replaced.

### 3.5 Consent with a verified sender

The gate of section 2 stays; its input changes from "declared node" to "node
whose signature verified". The first message from a verified, paired peer with
no trust entry creates a pending request exactly as in section 2 (same files,
same 202 receipt). The human runs `maw consent approve <id> <pin>` and the next
send from that peer is delivered. `maw consent trust <peer>` still pre-approves
and `maw trust` pairs still count. Consent is per sender node and action `hey`;
per oracle is open question 2.

### 3.6 What the operator token still does

Unchanged: it authenticates the operator and every local tool (dashboard, MCP,
CLI). A request with a valid peer signature is authorised for `POST /api/send`
(and read-only federation endpoints) only, never wake, launch, terminal or MCP.
A request with only the token behaves as today (an operator send), except that
if it declares a remote `X-Maw-From` and `--require-consent` is on, it is gated
as in section 2. A token holder cannot dodge the gate by naming a peer; sending
with no sender is a local operator send by definition.

### 3.7 Downgrade and rollback

- Everything new is off unless asked for: `--require-consent` for the gate, a
  later flag for signature verification (name open). Turning a flag off restores
  today's behaviour; no data migrates, and the files stay valid for the CLI.
- Once a peer has a stored key, an unsigned request claiming that peer's node is
  refused (`401 signature_required`), so omitting the signature is not a
  downgrade path. A peer with no key is unverified and gated by consent only.
- Rolling the server back leaves extra `peers.json` fields that old readers
  ignore; the consent files are the existing formats, so `maw consent` keeps
  working.
- A new sender talking to an old server just sends extra headers it ignores.

### 3.8 Logging and errors

Never logged: the operator token, PINs, pairing codes, private keys, signatures,
nonces. At most keyId, node name and the decision. Every refusal ends with a
command that fixes it, real values substituted (a clock-skew error shows the
offset and `date -u`; `signature_required` shows the pairing command).

## 4. Open questions for the maintainer

1. Where should the receiver's PIN be readable? Today a 0600 `<id>.pin` sidecar,
   because `maw consent list` shows no PIN. Options: make `maw consent list` in
   maw-core-plugin print it from the sidecar; store the plaintext PIN as an extra
   field in the request JSON (old code ignores unknown fields); or drop the PIN
   for local approval and rely on the human at the machine (the remote caller
   never sees it, so it guards against approving the wrong request, not against
   the caller).
2. Is per-node trust enough, or must consent be per oracle (`oracle:node`)? The
   trust file keys entries by node today.
3. Should `--require-consent` become the default once signatures land, and when?
4. Name and home of verification and pairing: a `--peer-signatures` flag, and
   `maw pair` in maw-core-plugin (it refuses today with "needs the old maw
   server") versus a `maw herdr` verb.
5. Does approving action `hey` also cover `inbox:true` sends? The gate treats
   them the same. `team-invite` and `plugin-install` actions exist in the file
   format but this server does not gate them.
6. `--engine` has no token and delegates remote auth to the host gateway: should
   the gate apply there, and should the gateway forward the signature headers
   untouched?
7. Pending lifetime (10 min), cap (20) and the nonce memory cap: right defaults?
   Should the cap be per peer?
8. Is Bun's Ed25519 WebCrypto support the floor, or should an ECDSA P-256
   fallback be specified?
9. Should a held or refused send appear in the delivery feed (`/api/feed`)? The
   gate does not record it today.
10. Should approval ever be possible from the dashboard? The current stance
    (human at the receiving terminal only) keeps the PIN out of the browser.
