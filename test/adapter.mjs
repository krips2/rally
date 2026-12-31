// In-memory D1 API test double using actual SQLite transactions.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
export const sql=new DatabaseSync(':memory:');
const schema=readFileSync(new URL('../migrations/0001_rally_sync.sql',import.meta.url),'utf8');
sql.exec(schema);sql.exec(schema);
const enrollment=readFileSync(new URL('../migrations/0002_automatic_enrollment.sql',import.meta.url),'utf8');
sql.exec(enrollment);sql.exec(enrollment);
const exchange=readFileSync(new URL('../migrations/0003_device_exchange.sql',import.meta.url),'utf8');
sql.exec(exchange);sql.exec(exchange);
const policy=readFileSync(new URL('../migrations/0004_group_cloud_policy.sql',import.meta.url),'utf8');
sql.exec(policy);sql.exec(policy);
export const env={
  LIMITER:{limit:async()=>({success:true})},
  DB:{
    prepare(statement){
      const p=sql.prepare(statement);
      let args=[];
      return {
        bind(...values){args=values;return this},
        first(){return p.get(...args)??null},
        run(){
          if(p.columns().length)return {results:p.all(...args),meta:{changes:0}};
          return {results:[],meta:{changes:p.run(...args).changes}};
        }
      };
    },
    batch(stmts){
      sql.exec('BEGIN');
      try{const r=stmts.map(s=>s.run());sql.exec('COMMIT');return r}
      catch(e){sql.exec('ROLLBACK');throw e}
    }
  }
};
