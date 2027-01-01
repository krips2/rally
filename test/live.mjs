import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

// No identity, secrets, or player data are needed for this probe.
export async function checkLive(url, request = fetch) {
  assert(/^https:\/\/rally-sync\.[a-z0-9-]+\.workers\.dev\/?$/i.test(url), 'Expected the rally-sync workers.dev URL.');
  const { origin } = new URL(url);
  const options = { redirect: 'error', signal: AbortSignal.timeout(15000) };
  const health = await request(origin + '/health', options);
  const body = await health.json();
  assert(health.ok && body.status === 'healthy' && body.schema === true && body.limiter === true && body.version === 1 && body.creatorEnrollment === true && body.deviceExchange === true && body.groupPolicy === true && body.recoveryEnrollment === true);
  const response = await request(origin + '/v1/sync/pull', {
    ...options, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'bad_request');
  console.log('PASS schema, rate limiter, API online and missing credentials refused.');
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await checkLive(process.argv[2]);
