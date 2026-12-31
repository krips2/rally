import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { sql } from './adapter.mjs';

export async function startRuntime() {
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url)));
  const { name, ...limit } = config.ratelimits[0];
  const mf = new Miniflare(await convertV4MiniflareOptions({
    modules: true, scriptPath: config.main, compatibilityDate: config.compatibility_date,
    bindings: config.vars, d1Databases: [config.d1_databases[0].binding],
    ratelimits: { [name]: limit }
  }));
  try {
    const db = await mf.getD1Database('DB');
    // SQLite separates the schema into complete statements, including triggers.
    const ddl = sql.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
    await db.batch(ddl.map(row => db.prepare(row.sql)));
    return {
      db,
      fetch: async req => mf.dispatchFetch(req.url, {
        method: req.method, headers: Object.fromEntries(req.headers),
        body: req.body ? await req.text() : undefined
      }),
      close: () => mf.dispose()
    };
  } catch (err) {
    await mf.dispose();
    throw err;
  }
}
