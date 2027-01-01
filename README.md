# Rally Cloudflare sync backend

Rally v1.28.0 uses this Worker and D1 for optional asynchronous sync. The cloud owner controls the shared group switch. Each member device connects automatically. Local records and WebRTC continue independently.

Keep GitHub Pages on `main`. The Worker entry point is `src/worker.mjs`. Wrangler ignores the static app files inherited from the website branch. Keep this branch separate from the website.

## Connect Cloudflare once

1. In the intended Cloudflare account, create an empty D1 database named `rally-sync-db` if it does not already exist. Reserve the Worker name `rally-sync` and enable the account's workers.dev subdomain. Connecting a Worker replaces its code and manages its bindings, so save any existing custom configuration first. Check that rate-limit namespace 12407 is available.
2. Open **Workers & Pages** and select **rally-sync → Settings → Builds → Connect**. For a new Worker, use **Create application** and import the GitHub repository. Restrict the GitHub integration to `krips2/rally`.
3. Use the settings below. Disable builds for other branches and previews. Limit write access to the production branch to trusted maintainers because pushes can deploy code and modify D1.
4. Select a Cloudflare user token for Workers Builds with Workers Scripts Edit and D1 Edit on the intended account. If Cloudflare creates a token, add D1 Edit under **My Profile → API Tokens** before retrying the build. Keep credentials in Cloudflare. Never put tokens, recovery files, invites, real player records or private keys in Git or chat.
5. Optionally set the build variable `RALLY_D1_ID` to the database UUID from D1 to pin the exact database. Start a production build and inspect the deployment and health checks.

| Setting | Value |
|---|---|
| Worker | `rally-sync` |
| Production branch | `cloudflare-sync` |
| Root directory | `/` |
| Node.js | 24 via `.node-version` |
| Build command | `npm test` |
| Deploy command | `npm run deploy` |
| Preview builds | Off |

The deploy script runs only on the production branch in Workers Builds. It looks up the database by name, checks any pinned ID and substitutes the real UUID in a temporary configuration. Leave the all-zero placeholder in Git. The script checks the bundle, applies pending migrations, deploys the Worker and probes the public API. The configured browser origin is `https://krips2.github.io`. The Worker requires the `DB` and `LIMITER` bindings.

If publishing fails after a successful migration, keep the tables and retry. If the health check fails after publishing, the Worker may already be live. Check the deployment log and repeat the probe with the actual URL.

```sh
npm run check:live -- https://rally-sync.YOUR-SUBDOMAIN.workers.dev
```

The probe checks schema objects, the rate-limit binding and rejection of an empty request. It sends no player records.

## Automatic creator enrollment

Check GET /health for healthy status and creatorEnrollment set to true after deployment. Migration 0002 adds a quota table, an index and three triggers without rewriting existing groups. The previous API remains available to existing clients.

On the original group creator device, open Group & settings → Cloud sync → Turn on and confirm. Only this action registers a group. The signed request carries the creator public key, the last 32 characters of the group ID and a commitment to the locally generated initial key. The Worker reconstructs the group ID with the verified signer ID and checks its hash. It can therefore learn the group ID. No group secret, invitation or encryption key is sent. Existing owner bindings and suspensions are preserved. A failed setup can be retried on the same device. Keep that device and its browser storage.

Enrollment is open to any creator of a valid Rally group. The signature proves control of the creator key but does not establish a real-world identity. An individual can have multiple keys. The service allows up to 50 new enrollments in total, 10 per creator, 32 device identities per group including revoked devices, 10,000 records and 5 MiB of encoded ciphertext per group. Pre-existing enrollments are exempt from these new caps. Repeated event IDs do not consume extra storage. A quota failure rolls back the whole affected request. These are resource limits, not billing guarantees. Check Cloudflare usage and capacity regularly. Pausing leaves the stored records and enrollment in place.

### Owner-controlled group sync

Migration 0004 stores one policy per enrolled group. Verify groupPolicy in /health after deployment. The owner publishes the setting with a signed request. When an existing owner opens a group for the first time after upgrading, their previous choice initializes the shared policy. Initialization never replaces an existing policy. Until that visit, older enrollments retain their previous behavior. A member's previous device-specific pause no longer overrides an active group policy.

Member devices check the selected group on startup, reconnect, return to foreground and periodically while open. The status request carries an opaque group-specific locator derived from the group handle and the shared secret. It contains no raw invitation, player name, device ID or score. The Worker still sees connection metadata. The status response reports whether a policy exists and whether transfers are enabled. With resolve enabled, it includes opaque hashes for matching the route and recognizing an interrupted owner setup. A lookup cannot authorize device access.

Turning the group off requires an online owner. A successful update gates transfers, registration and pairing inside D1 transactions for all clients, including earlier versions. Existing records and credentials survive. Re-enabling the group resumes access for eligible devices. Operator suspension always takes precedence. Neither the shared switch nor device exchange changes peer sync.

### Automatic device exchange

Migration 0003 adds a separate request table and expiry, capacity and revocation controls. After deploying, verify that /health shows deviceExchange as true. The owner and player should both use v1.27.0 or later for the group switch. Manual pairing remains available for older versions.

1. An active player opens a cloud-enabled group. Rally saves a fresh, non-exportable ECDH private key on that device and sends a signed public request. The signing key is separate. This request alone gives no read or write access to group records.
2. When the owner next syncs the group, Rally verifies each request against the local active device roster, the signature, the group and the expiration time. A successful grant registers the device and queues a signed encrypted response in the same transaction. The plaintext group keys stay on the devices.
3. The player opens the group again. Rally verifies the owner's signed reply, checks the device and request nonce, decrypts the keys and verifies a group record before turning sync on. Acknowledgement clears the response. Uncollected requests expire after seven days, with cleanup on access. Each group has at most 64 pending or uncollected entries. Rally retries automatically on later visits.

The owner must already know the player device from group membership. New or recovered devices may need peer sync. Membership becomes the trust boundary for cloud access. Keep invites private and review the roster. The owner must sync to process grants and removals. A paused owner cannot do either. Confirmed device removals trigger revocation and key rotation. A missing local record alone does not trigger permanent revocation. Explicitly revoked identities cannot request access again. Prior downloads cannot be erased. Keep independent local backups.

### First setup after profile recovery or in an ownerless group

In v1.28.0 the active creator can use Turn on from the phone that completed profile recovery. Rally replays group membership locally and requires an approved recovery to the current primary signing key. The Worker receives the signed recovery requests and approvals, including group and public device identifiers. It verifies both signatures and the chain from the creator to the requesting phone (up to eight recoveries). Names, scores, private keys and group secrets stay out of the setup proof. The proof is checked in memory.

In groups with a legacy ID and no recorded creator, an active member selects Set up and confirms Become cloud owner and turn on sync. The first successful claim controls the group. Existing cloud setups continue to use their original devices and keys. No operator action is required for first setup.

The Worker lacks a roster before initial sync. It cannot independently establish a signer's membership. Keep invites private. Anyone holding the shared secret could attempt to reserve the first policy using a modified client. Rally checks the active roster before setup and before accepting keys. A recovered route is bound to the locally approved signer and the group lookup. If the phone lacks the approval, sync with an up-to-date peer. A conflicting policy blocks setup. Preserve existing browser storage and investigate any unexpected conflict.

The enrollment transaction checks the original enrollment and shared policy, including suspended and paused groups. It pins the first cloud key commitment and reserves the policy atomically. Profile recovery does not transfer an existing cloud owner's role or restore encryption keys. Keep the original owner device and browser data.

## HTTP interface

Use GET /health, an unsigned POST for the opaque status check, or a signed JSON POST for all data operations. OPTIONS supports browser preflight. All other methods and routes are rejected. The supplied client builds requests with the existing Rally identity. Use the exact origin, with no trailing slash. Each request includes group, device, ts (Unix seconds), nonce (16 random bytes encoded base64url) and data. X-Rally-Signature is a P-256 ECDSA SHA-256 Web Crypto signature, encoded unpadded base64url, over the newline-separated version string Rally-Sync-v1, POST, origin, path and raw JSON. Clock tolerance is 120 seconds. Generate a fresh request and nonce on retries.

| Route | Data fields | Result |
|---|---|---|
| /v1/group/status | locator, optional resolve | Read the group setting without sending a player identity |
| /v1/devices/policy | lookup, enabled, initialize, optional base | Owner sets or initializes group cloud sync |
| /v1/groups | pub, keyTag and suffix with optional lookup, bootstrap, or prior legacy approval | Verify first setup or reuse an existing owner binding and return the group epoch |
| /v1/exchange | pub, request, until | Post a signed request or retrieve a reply on the same device |
| /v1/exchange/cancel | pub, request | Withdraw or acknowledge the matching request |
| /v1/devices/pending | empty | Owner fetches pending requests and active cloud IDs |
| /v1/devices/grant | pub, request, reply, epoch | Owner atomically registers the device and stores the encrypted reply |
| /v1/devices/register | pub (approved device public JWK) | Owner registers one device |
| /v1/devices/revoke | device (full signing key ID) | Owner revokes one device and advances the epoch once |
| /v1/sync/push | events (1–16 sealed records) | Per-event stored, duplicate or conflict receipt |
| /v1/sync/pull | after, through, limit (all optional) | Incremental page of encrypted records |
| /v1/sync/verify | after, through, limit, ack (all optional) | Manifest of event IDs and fingerprints plus client-reported acknowledgement |
| /v1/sync/rebuild | same as pull, start at 0 | Paginated history without modifying any local or cloud records |

## Client integration requirements

- Use a new random AES-256-GCM key for each group and epoch. Distribute keys only to authorized devices through an authenticated encrypted channel. Key transfer and storage are client work, outside this backend. Keep prior keys for history. Never send group secrets, private signing keys or raw AES keys to the Worker. Revocation blocks future API calls for that device. Advancing an epoch is a signal for clients to rotate keys, it does not itself distribute keys or erase downloaded data. Reconcile Rally device changes with this separate cloud access list before enabling a group.
- Seal validated signed events on the phone. The server authenticates the submitter and stores ciphertext, identifiers, fingerprints and operational metadata. It cannot check the enclosed event itself. Use unseal, then Rally's own validation, authorization, conflict rules and durable merge before moving a local cursor. The Worker trusts approved devices to submit genuine records. A corrupt or conflicting upload must be investigated rather than overwritten. Retain local copies, encrypted backups and P2P repair. The Worker does not handle videos, logging exports or identity recovery.
- Push requests have a 256 KiB JSON cap. A single encrypted item can be at most 128 KiB. Split batches by byte size. A successful HTTP response may contain a conflict receipt. Compare the returned fingerprint and keep mismatches pending. A repeated event sealed with another random IV still deduplicates by its event ID and plaintext signed-record fingerprint.
- Start pull with the last successfully merged sequence. Reuse the response through value and send after equal to next until more is false. Then begin another pull without through. Use separate local cursors per group and device. Gaps are normal. Page caps are 16 records and 256 manifest entries. For full verification compare every ID and fingerprint from zero against local records. Acknowledgement is client-reported and cannot prove integrity.
- For rebuild, download all pages into temporary storage, verify them, compare to the local journal, preserve unsent events and merge safely. Never discard local events because they are absent in the cloud. If an invalid cursor follows a D1 restore, verify from zero. Reconcile with peers even when the cloud is available.
- Retry transient failures with capped exponential backoff and jitter. Respect rate limiting (429). On 401 check the clock/signature. On 403 check authorization and epoch. On 409 inspect the error and reconcile before resuming. Cloud sync should not block local scoring or WebRTC.
- No more than 180 requests per minute per incoming IP per Cloudflare location by default. This is approximate. Monitor CPU, storage and D1 read/write usage during a pilot. Nonce tracking consumes D1 writes on reads too. Restrict access to D1 administration and avoid logging request bodies.
- To suspend a group, set enabled=0 in sync_enrollments for that specific group. Set it back to 1 to resume. To roll back the Worker use Cloudflare deployment history. Preserve the D1 tables. Owner key replacement needs a separate verified administrator recovery process.

## Verification

Use Node.js 24 and run the following from the repository root. Tests use synthetic identities with a SQLite adapter and a local Workers runtime. Deployment tests simulate the Cloudflare commands. No account credentials are required.

```sh
npm ci
npm test
npx wrangler deploy --dry-run
npx wrangler d1 migrations apply DB --local
npm run dev
```

Pilot with a private test group before enrolling real players.

[Cloudflare D1](https://developers.cloudflare.com/d1/get-started/) · [Bindings and limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) · [D1 CLI](https://developers.cloudflare.com/d1/cli-commands/)
