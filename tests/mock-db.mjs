const copy=x=>x===undefined?x:structuredClone(x);
class MockTable{
 constructor(key){this.key=key;this.rows=new Map()}
 async get(k){return copy(this.rows.get(k))}
 async put(x){this.rows.set(x[this.key],copy(x));return x[this.key]}
 async add(x){if(this.rows.has(x[this.key]))throw Error("ConstraintError");return this.put(x)}
 async bulkGet(keys){return Promise.all(keys.map(k=>this.get(k)))}
 async bulkPut(rows){for(const x of rows)await this.put(x)}
 async bulkAdd(rows){for(const x of rows)await this.add(x)}
 async delete(k){this.rows.delete(k)}
 async toArray(){return [...this.rows.values()].map(copy)}
 async count(){return this.rows.size}
 async update(k,fields){const x=await this.get(k);if(!x)return 0;await this.put({...x,...fields});return 1}
 where(prop){const query=predicate=>({toArray:async()=>[...this.rows.values()].filter(x=>predicate(x[prop])).map(copy),count:async()=>[...this.rows.values()].filter(x=>predicate(x[prop])).length,delete:async()=>{for(const [k,x] of this.rows)if(predicate(x[prop]))this.rows.delete(k)}});return{equals:value=>query(x=>x===value),startsWith:value=>query(x=>typeof x==="string"&&x.startsWith(value))}}
}
export class MockDB {
 constructor(){this.groups=new MockTable("id");this.events=new MockTable("id");this.meta=new MockTable("key");this.queue=Promise.resolve()}
 version(){return{stores:()=>{}}}
 transaction(mode,...args){const fn=args.pop(),tables=args;const job=this.queue.catch(()=>{}).then(async()=>{const old=tables.map(t=>copy(t.rows));try{return await fn()}catch(err){for(let i=0;i<tables.length;i++)tables[i].rows=old[i];throw err}});this.queue=job;return job}
}
