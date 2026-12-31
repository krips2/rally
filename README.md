# Rally Cloudflare sync backend

This branch adds a Worker and a D1 database for asynchronous sync. Rally 1.23.7 continues to use local records and WebRTC. The app still needs client integration, group enrollment and secure key distribution before players can sync through Cloudflare.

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

## Verify the first D1 migration

After the production build, open the `rally-sync-db` console in Cloudflare and run this read-only query. A successful first migration returns seven rows, even before any group is enrolled.

```sql
SELECT name FROM sqlite_master
WHERE type = 'table' AND name IN (
  'sync_checkpoints',
  'sync_devices',
  'sync_enrollments',
  'sync_events',
  'sync_groups',
  'sync_nonces',
  'sync_revocations'
)
ORDER BY name;
```

## Enroll a group after client integration

The Worker starts with no approved groups. The owner device can display the public enrollment identifiers produced by `groupHandle(localGroupId)` and `deviceId(identity.pub)` in `src/client.mjs`. Verify that the device belongs to the group owner or designated legacy administrator. In the D1 console, substitute both actual 64-character lowercase hex values in this one-time operation.

```sql
INSERT INTO sync_enrollments (group_id,owner_id)
VALUES ('REPLACE_WITH_GROUP_HANDLE','REPLACE_WITH_OWNER_DEVICE_ID')
ON CONFLICT(group_id) DO NOTHING;
```

Only the approved owner can activate the group and register additional devices. The operator must verify both identifiers independently. Do not use the invite secret, player name or an abbreviated ID. No SQL console operations are needed to sync individual records.

## HTTP interface

Use GET /health or a signed JSON POST. OPTIONS supports browser preflight. All other methods and routes are rejected. The supplied client builds requests with the existing Rally identity. Use the exact origin, with no trailing slash. Each request includes group, device, ts (Unix seconds), nonce (16 random bytes encoded base64url) and data. X-Rally-Signature is a P-256 ECDSA SHA-256 Web Crypto signature, encoded unpadded base64url, over the newline-separated version string Rally-Sync-v1, POST, origin, path and raw JSON. Clock tolerance is 120 seconds. Generate a fresh request and nonce on retries.

| Route | Data fields | Result |
|---|---|---|
| /v1/groups | pub (owner public JWK) | Activate an approved group and get its epoch |
| /v1/devices/register | pub (approved device public JWK) | Owner registers one device |
| /v1/devices/revoke | device (full signing key ID) | Owner revokes one device and advances the epoch once |
| /v1/sync/push | events (1–16 sealed records) | Per-event stored, duplicate or conflict receipt |
| /v1/sync/pull | after, through, limit (all optional) | Incremental page of encrypted records |
| /v1/sync/verify | after, through, limit, ack (all optional) | Manifest of event IDs and fingerprints plus client-reported acknowledgement |
| /v1/sync/rebuild | same as pull, start at 0 | Paginated history without modifying any local or cloud records |

## Client integration requirements

- Use a new random AES-256-GCM key for each group and epoch. Distribute keys only to authorized devices through an authenticated encrypted channel. Key transfer and storage are client work, outside this backend. Keep prior keys for history. Never send group secrets, private signing keys or raw AES keys to the Worker. Revocation blocks future API calls for that device. Advancing an epoch is a signal for clients to rotate keys, it does not itself distribute keys or erase downloaded data. Reconcile Rally device changes with this separate cloud access list before enabling a group.
- Seal validated signed events on the phone. The server only authenticates the submitter and stores ciphertext, opaque IDs, fingerprint and operational metadata. It cannot check the enclosed event itself. Use unseal, then Rally's own validation, authorization, conflict rules and durable merge before moving a local cursor. The Worker trusts approved devices to submit genuine records. A corrupt or conflicting upload must be investigated rather than overwritten. Retain local copies, encrypted backups and P2P repair. The Worker does not handle videos, logging exports or identity recovery.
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
