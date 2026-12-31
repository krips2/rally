import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { release } from '../deploy.mjs';
import { checkLive } from './live.mjs';
import worker from '../src/worker.mjs';
import { env } from './adapter.mjs';

const target = { name: 'rally-sync-db', uuid: crypto.randomUUID() };
const build = { WORKERS_CI: '1', WORKERS_CI_BRANCH: 'cloudflare-sync', WRANGLER_CI_OVERRIDE_NAME: 'rally-sync' };
const url = 'https://rally-sync.example.workers.dev';
const path = 'wrangler.deploy.' + process.pid + '.jsonc';
let calls = [];
function runner(dbs = [target], failAt = 0) {
  calls = [];
  return args => {
    calls.push(args);
    if (calls.length === 1) {
      assert.deepEqual(args, ['d1', 'list', '--json']);
      return JSON.stringify(dbs);
    }
    assert.deepEqual(args.slice(-2), ['--config', path]);
    const config = JSON.parse(readFileSync(path));
    assert.equal(config.d1_databases[0].database_id, target.uuid);
    if (calls.length === failAt) throw new Error('simulated failure');
    return 'SIMULATED deployment of rally-sync\n  ' + url + '\n';
  };
}
for (const override of [{WORKERS_CI_BRANCH:'main'}, {WORKERS_CI:''}, {WRANGLER_CI_OVERRIDE_NAME:'other'}]) {
  await assert.rejects(release({...build, ...override}, runner()), /Deploy only|Unexpected Worker/);
  assert.equal(calls.length, 0);
}
for (const dbs of [[], [target,target], [{...target,name:'other'}], [{...target,uuid:'invalid'}]]) {
  await assert.rejects(release(build, runner(dbs)), /Verify rally-sync-db/);
  assert.equal(calls.length, 1);
}
await assert.rejects(release({...build,RALLY_D1_ID:crypto.randomUUID()},runner()), /Verify rally-sync-db/);
for (const step of [2,3,4]) {
  await assert.rejects(release(build, runner([target], step)), /simulated failure/);
  assert.equal(calls.length,step);
  assert(!existsSync(path));
}
let probes = 0;
await release({...build,RALLY_D1_ID:target.uuid}, runner(), async origin => {
  assert.equal(origin,url);
  if (++probes === 1) throw new Error('simulating DNS propagation');
  await checkLive(origin, (address,options) => worker.fetch(new Request(address,options),env));
}, async () => {});
assert.equal(probes, 2);
assert.deepEqual(calls.slice(1).map(args=>args.slice(0,-2)), [
  ['deploy','--dry-run'], ['d1','migrations','apply','DB','--remote'], ['deploy','--keep-vars']
]);
assert(!existsSync(path));
console.log('PASS simulated deployments, target guards, failure handling, cleanup and retries');
