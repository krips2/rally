import { spawnSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { checkLive } from './test/live.mjs';

function wrangler(args, capture = false) {
  const result = spawnSync(process.execPath, [resolve('node_modules/wrangler/bin/wrangler.js'), ...args], {
    encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Wrangler failed at ' + args.join(' '));
  return result.stdout;
}

export async function release(env, run = wrangler, verify = checkLive, pause = wait) {
  if (env.WORKERS_CI_BRANCH !== 'cloudflare-sync' || env.WORKERS_CI !== '1') {
    throw new Error('Deploy only from cloudflare-sync in Workers Builds.');
  }
  const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
  const [binding] = config.d1_databases;
  if (config.name !== 'rally-sync' || (env.WRANGLER_CI_OVERRIDE_NAME && env.WRANGLER_CI_OVERRIDE_NAME !== config.name)
      || config.d1_databases.length !== 1 || binding.binding !== 'DB' || binding.database_name !== 'rally-sync-db') {
    throw new Error('Unexpected Worker or D1 target.');
  }
  const databases = JSON.parse(run(['d1', 'list', '--json'], true));
  const matches = databases.filter(db => db.name === binding.database_name);
  const id = matches[0]?.uuid;
  if (matches.length !== 1 || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
      || /^0{8}(-0{4}){3}-0{12}$/.test(id) || (env.RALLY_D1_ID && id !== env.RALLY_D1_ID)) {
    throw new Error('Verify rally-sync-db, its ID, the target account and D1 permissions.');
  }
  binding.database_id = id;
  const path = 'wrangler.deploy.' + process.pid + '.jsonc';
  writeFileSync(path, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
  let output;
  try {
    run(['deploy', '--dry-run', '--config', path]);
    // Temporary integration test. Only two public fingerprints are used.
    // No private keys enter the build. The test clients use the deployed API.
    if (run === wrangler) {
      const group = '697af89d8a34603bbfb50cf91d9a67eff871903d2091a74d949d7f3cf50bfc36';
      const owner = 'dbef18a2b7886fa1ad152d1fe8b298302749ea78ad14e49307c9c8a3bc2ed67e';
      const where = "group_id='" + group + "'";
      const authorized = where + " AND owner_id='" + owner + "'";
      const tables = ['sync_checkpoints','sync_events','sync_nonces','sync_revocations','sync_devices','sync_groups','sync_enrollments'];
      const sql = command => {
        const result = JSON.parse(run(['d1','execute','DB','--remote','--config',path,'--json','--command',command], true));
        if (!result.length || !result.every(r => r.success)) throw new Error('D1 test command failed.');
        return result.at(-1).results[0]?.n;
      };
      const rows = 'SELECT ' + tables.map(t => '(SELECT count(*) FROM ' + t + ' WHERE ' + where + ')').join('+') + ' AS n';
      if (sql(rows) !== 0) throw new Error('Test group is not new. Refusing to proceed.');
      const cleanup = tables.map(t => 'DELETE FROM ' + t + ' WHERE ' + where +
        ' AND EXISTS (SELECT 1 FROM sync_enrollments WHERE ' + authorized + ')').join(';') + ';' + rows;
      try {
        sql("INSERT INTO sync_enrollments (group_id,owner_id) VALUES ('" + group + "','" + owner + "')");
        console.log('Enrolled one synthetic group. Waiting for the test checkpoint.');
        const until = Date.now() + 240000;
        while (Date.now() < until) {
          await pause(12000);
          if (sql("SELECT count(*) AS n FROM sync_checkpoints WHERE " + where + " AND device_id='" + owner + "'") === 1) return;
        }
        throw new Error('No checkpoint was received in the test window.');
      } finally {
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            if (sql(cleanup) !== 0) throw new Error('Synthetic rows remain.');
            console.log('All seven tables verified clear of synthetic test rows.');
            break;
          } catch (err) {
            if (attempt === 2) throw err;
            await pause(3000);
          }
        }
      }
    }
    run(['d1', 'migrations', 'apply', 'DB', '--remote', '--config', path]);
    output = stripVTControlCharacters(run(['deploy', '--keep-vars', '--config', path], true));
    console.log(output);
  } finally {
    unlinkSync(path);
  }

  const url = output.match(/https:\/\/rally-sync\.[a-z0-9-]+\.workers\.dev(?=[\s/]|$)/i)?.[0];
  if (!url) throw new Error('Worker published. Check its workers.dev URL manually with npm run check:live.');
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await verify(url);
      return;
    } catch (err) {
      if (attempt === 5) throw new Error('Worker published but live verification failed.', {cause: err});
      await pause(attempt * 3000);
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await release(process.env);
