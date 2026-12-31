# Rally Cloudflare sync backend

Rally v1.25.0 uses this Worker and D1 for optional asynchronous sync. Enrollment is per group and device. Local records and WebRTC continue independently.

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

Other devices still need an approval from the cloud owner. Verify the player and device before releasing the encrypted approval. Keep independent local backups.

### Groups without a recorded creator

Only use this exception for legacy IDs. The intended owner selects Set up and sends the approval request privately. Independently verify group membership and the intended device with the group. The request is a SHA-256 digest of the legacy group handle and the owner device ID with a protocol prefix. It is specific to that group and device.

In Cloudflare, edit the rally-sync Worker variable RALLY_LEGACY_APPROVALS. Append the verified 64-character request to the comma-separated list, preserving other pending approvals, then deploy the variable change. The player can now select Turn on after approval. Remove that request from the variable after enrollment. The existing binding remains active. No D1 console access is needed. If an owner was already enrolled, use the existing device approval flow instead.

## HTTP interface

Use GET /health or a signed JSON POST. OPTIONS supports browser preflight. All other methods and routes are rejected. The supplied client builds requests with the existing Rally identity. Use the exact origin, with no trailing slash. Each request includes group, device, ts (Unix seconds), nonce (16 random bytes encoded base64url) and data. X-Rally-Signature is a P-256 ECDSA SHA-256 Web Crypto signature, encoded unpadded base64url, over the newline-separated version string Rally-Sync-v1, POST, origin, path and raw JSON. Clock tolerance is 120 seconds. Generate a fresh request and nonce on retries.

| Route | Data fields | Result |
|---|---|---|
| /v1/groups | pub, optional suffix or legacy ID with keyTag | Verify the signed creator claim or an approved legacy owner, then return the group epoch |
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
