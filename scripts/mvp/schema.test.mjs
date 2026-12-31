import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFile, readdir } from "node:fs/promises";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import * as schema from "../../db/schema.ts";

const json = async name=>JSON.parse(await readFile("drizzle/meta/"+name+".json","utf8"));
test("official journal, SQL, snapshot chain and live Drizzle schema agree",async()=>{
  const {entries,dialect} = await json("_journal");
  assert.equal(dialect,"sqlite");
  assert.deepEqual(entries.map(e=>e.idx),[0,1,2,3,4,5,6,7,8,9]);
  const files=(await readdir("drizzle")).filter(n=>n.endsWith(".sql")).sort();
  assert.deepEqual(files,entries.map(e=>e.tag+".sql"));
  const db = new DatabaseSync(":memory:");
  try {
    let previous = "00000000-0000-0000-0000-000000000000";
    let snapshot;
    for(const {idx,tag,when} of entries){
      assert.equal(tag.slice(0,5),String(idx).padStart(4,"0")+"_");
      assert.ok(when > (entries[idx-1]?.when ?? 0));
      db.exec(await readFile("drizzle/"+tag+".sql","utf8"));
      // Historical 0001 is SQL-only. 0002 points directly to 0000.
      if(idx===1) continue;
      snapshot=await json(tag.slice(0,4)+"_snapshot");
      assert.equal(snapshot.prevId,previous);
      previous=snapshot.id;
    }
    const current=await generateSQLiteDrizzleJson(schema);
    assert.deepEqual(await generateSQLiteMigration(snapshot,current),[]);
    const names=type=>db.prepare("SELECT name FROM sqlite_schema WHERE type=? AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all(type).map(r=>r.name);
    assert.deepEqual(names("table"),Object.keys(current.tables).sort());
    assert.deepEqual(names("index"),Object.values(current.tables).flatMap(t=>Object.keys(t.indexes)).sort());
    assert.deepEqual(names("trigger"),["quota_reservations_apply_settlement"]);
    for(const table of Object.values(current.tables)){
      const rows=db.prepare("SELECT * FROM pragma_table_info(?)").all(table.name);
      assert.deepEqual(rows.map(r=>r.name).sort(),Object.keys(table.columns).sort(),table.name);
      for(const row of rows){
        const column=table.columns[row.name];
        assert.equal(row.type.toLowerCase(),column.type);
        assert.equal(Boolean(row.notnull),column.notNull);
      }
      for(const index of Object.values(table.indexes)){
        const columns=db.prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno").all(index.name);
        assert.deepEqual(columns.map(c=>c.name),index.columns,index.name);
      }
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
  } finally {db.close()}
});
