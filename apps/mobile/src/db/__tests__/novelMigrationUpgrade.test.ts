// File-backed synthetic SQLite migrations. The existing Vitest native driver
// harness is used, but production database.ts open/migrate and all real DDL
// execute unchanged. No real app database, token, phone, or user text.
import { expect, it } from "vitest";
import * as SQLite from "expo-sqlite";
import type { SQLiteDatabase } from "expo-sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { closeDatabase, getDatabase, openDatabase } from "../database";
import { DATABASE_NAME, MIGRATIONS, SCHEMA_VERSION } from "../schema";

const P = "fixture-project", C = "fixture-chapter", RETIRED = "fixture-retired", V = "fixture-retired-volume";
const AT = 1766000000000;
const A = JSON.stringify(["fixture-instance-a", "fixture-device-a", "a".repeat(64)]);
const B = JSON.stringify(["fixture-instance-b", "fixture-device-b", "b".repeat(64)]);
const SAME_ANNOTATION = "b29f8918-cb64-41de-89ba-8980b3d301f4";

function assertFixturePath(db: SQLiteDatabase, file: string): void {
  // The test harness must really have opened the new, private file.
  if (db.databasePath !== file) throw new Error("Unsafe migration test database path");
}

async function readVersion(db: SQLiteDatabase): Promise<number | undefined> {
  return (await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version"))?.user_version;
}

async function tableExists(db: SQLiteDatabase, name: string): Promise<boolean> {
  return !!await db.getFirstAsync("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [name]);
}

async function withSyntheticLegacyFile(
  version: 16 | 17 | 18 | 19,
  seed: (db: SQLiteDatabase) => Promise<void>,
  check: (file: string) => Promise<void>,
): Promise<void> {
  // Never inherit a caller's configured backing file or repurpose an existing
  // database. The test creates its own exact path and removes only that dir.
  if (process.env.TASK_DOCK_TEST_DB_FILE !== undefined) throw new Error("Unsafe preconfigured migration fixture file");
  await closeDatabase();
  const dir = mkdtempSync(join(tmpdir(), "taskdock-novel-migration-"));
  const file = join(dir, "synthetic.sqlite");
  process.env.TASK_DOCK_TEST_DB_FILE = file;
  try {
    const legacy = await SQLite.openDatabaseAsync(DATABASE_NAME);
    try {
      assertFixturePath(legacy, file);
      await legacy.execAsync("PRAGMA journal_mode=WAL");
      await legacy.withTransactionAsync(async () => {
        for (const migration of MIGRATIONS.filter(entry => entry.version <= version)) {
          await legacy.execAsync(migration.sql);
        }
        await legacy.execAsync(`PRAGMA user_version=${version}`);
        expect(await readVersion(legacy)).toBe(version);
        await seed(legacy);
      });
    } finally {
      await legacy.closeAsync();
    }
    // The old file was physically closed. Production openDatabase must read
    // user_version from disk and run the actual outstanding migration list.
    await check(file);
  } finally {
    try { await closeDatabase(); }
    finally {
      delete process.env.TASK_DOCK_TEST_DB_FILE;
      // Resolve and verify the exact test-owned path before recursive cleanup.
      const resolved = resolve(dir);
      if (dirname(resolved) !== resolve(tmpdir()) || !basename(resolved).startsWith("taskdock-novel-migration-")) {
        throw new Error("Unsafe migration fixture cleanup target");
      }
      rmSync(resolved, { recursive: true, force: true });
    }
  }
}

async function openMigrated(file: string): Promise<SQLiteDatabase> {
  const db = await openDatabase();
  assertFixturePath(db, file);
  expect(await readVersion(db)).toBe(SCHEMA_VERSION);
  expect(SCHEMA_VERSION).toBe(19);
  return db;
}

// Literal raw strings intentionally include larger-than-safe JS integers,
// significant whitespace, unknown fields, and duplicate UNKNOWN extension
// member names. These old opaque bytes must not be rewritten by migrations.
const kvRows: Array<[string, string]> = [
  ["novel.editDrafts.v1", `{ "${P}": { "${C}": {"title":"local draft","content":"synthetic private draft","savedAt":${AT+1},"baseUpdatedAt":${AT},"baseContent":"desktop original","extension":9007199254740993}, "${RETIRED}":{"title":"retired manuscript","content":"private retired text","savedAt":${AT+3},"baseUpdatedAt":${AT},"future":{"x":1,"x":2}} } }`],
  ["novel.annotations.v1", `{"${P}":{"${C}":{"0":{"excerpt":"old unscoped excerpt","note":"unknown origin","savedAt":${AT},"future":9007199254740993}}}}`],
  ["novel.bookmarks.v1", `{"${P}":{"${C}":{"bookId":"${P}","chapterId":"${C}","percent":0.35,"savedAt":${AT}}}}`],
  ["novel.draftHistory.v1", `{"${P}":{"${C}":[{"id":"legacy-history","projectId":"${P}","chapterId":"${C}","title":"old revision","content":"old synthetic text","savedAt":${AT},"trigger":"manual","wordCount":8,"deltaWords":0,"future":9007199254740993}]}}`],
  ["novel.draftOutbox.v1", JSON.stringify({ [P]: { [C]: { projectId:P,chapterId:C,title:"frozen old",content:"queued original",draftSavedAt:AT,
    baseUpdatedAt:AT,baseContent:"desktop original",sentAt:AT+2,status:"pending",destination:A,reviewIssueIds:[] } } })],
  [`novel.lastRead.${P}`, C],
  [`novel.lastRead.${P}.position`, JSON.stringify({ chapterId:C,percent:0.35,updatedAt:AT })],
  [`novel.localProgress.v1.${P}`, JSON.stringify({ projectId:P,chapterId:C,paragraphIndex:1,percent:0.35,mode:"read",updatedAt:AT })],
  [`novel.progressByDestination.v1.${JSON.stringify([A,P])}`, JSON.stringify({ projectId:P,chapterId:C,paragraphIndex:2,percent:0.5,mode:"read",updatedAt:AT })],
  [`novel.progressByDestination.v1.${JSON.stringify([B,P])}`, JSON.stringify({ projectId:P,chapterId:RETIRED,paragraphIndex:3,percent:0.75,mode:"edit",updatedAt:AT-1 })],
  [`novel.dailyWords.v1.${P}`, '{"date":"2025-12-17","words":42}'],
  [`novel.progressWordsByDestination.v1.${JSON.stringify([A,P])}`, '{"date":"2025-12-17","words":12}'],
  ["fixture.unrelated", '{"larger":9007199254740993,"opaque":[1,2,3]}'],
];

async function seedLegacyBusiness(db: SQLiteDatabase): Promise<void> {
  await db.runAsync("INSERT INTO novel_projects(id,name,status,created_at,updated_at,server_rev) VALUES(?,?,?,?,?,?)",
    [P,"synthetic novel","active",AT,AT,14]);
  await db.runAsync("INSERT INTO novel_volumes(id,project_id,title,sort_order,created_at,updated_at,server_rev,deleted_at) VALUES(?,?,?,?,?,?,?,?)",
    [V,P,"retired volume",1,AT,AT,16,AT+9]);
  for (const [id, volume, content] of [[C,null,"desktop original"],[RETIRED,V,"retired original"]] as const) {
    // A child may arrive before its parent tombstone. Preserve original raw
    // mirror rows; migration is not a visibility/remapping operation.
    await db.runAsync(`INSERT INTO novel_chapters(id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at,server_rev)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, [id,P,volume,id,content,7,0,AT,AT,15]);
  }
  const companion = '{"version":1,"generatedAt":1766000000000,"future":9007199254740993}';
  await db.runAsync("INSERT INTO novel_companion_snapshots(project_id,payload,generated_at,server_rev) VALUES(?,?,?,?)",
    [P,companion,AT,12]);
  for (const [key,value] of kvRows) await db.runAsync("INSERT INTO kv(key,value) VALUES(?,?)", [key,value]);
  const draftPatch = {projectId:P,chapterId:C,title:"frozen old",content:"queued original",draftSavedAt:AT,
    baseUpdatedAt:AT,baseContent:"desktop original",sentAt:AT+2,reviewIssueIds:[]};
  const frozen = JSON.stringify({type:"create",destination:A,patch:draftPatch});
  const held = JSON.stringify({type:"create",destination:B,patch:{...draftPatch,chapterId:RETIRED}});
  const progress = JSON.stringify({type:"update",destination:A,patch:{projectId:P,chapterId:C,paragraphIndex:1,percent:0.35,mode:"read",updatedAt:AT}});
  const unknown = '{"type":"future","payload":{"large":9007199254740993,"x":1,"x":2}}';
  const outbox = [
    ["old-draft","novel_draft",P+":"+C,frozen,"pending",2,null],
    ["old-held","novel_draft",P+":"+RETIRED,held,"held",4,"unresolved old source"],
    ["old-progress","novel_progress",P,progress,"failed",1,"offline"],
    ["old-unknown","novel_draft",P+":"+C,unknown,"held",3,"unknown"],
  ] as const;
  for (const [op,entity,target,payload,state,attempts,error] of outbox) {
    await db.runAsync(`INSERT INTO outbox(op_id,entity,target_id,base_rev,payload,created_at,state,attempts,last_error,last_attempt_at)
      VALUES(?,?,?,0,?,?,?,?,?,?)`, [op,entity,target,payload,AT,state,attempts,error,AT+1]);
  }
  await db.runAsync("INSERT INTO sync_conflicts(op_id,entity,target_id,reason,server_json,created_at) VALUES(?,?,?,?,?,?)",
    ["old-held","novel_draft",P+":"+RETIRED,"record_missing",null,AT+4]);
  const intakePayload = JSON.stringify({kind:"excerpt",projectId:P,chapterId:C,note:"separate v16 intake"});
  await db.runAsync(`INSERT INTO novel_intake_submissions(id,kind,project_id,chapter_id,paragraph_index,payload_json,payload_hash,
    destination,delivery_state,prepared_at,legacy_source_key,imported_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ["intake-v16","excerpt",P,C,0,intakePayload,"c".repeat(64),A,"queued",AT,"fixture-pre-v17",AT]);
}

function annotation(note:string,chapterId=C):string {
  return JSON.stringify({projectId:P,chapterId,paragraphIndex:0,excerpt:"synthetic excerpt",
    note,anchorHash:null,chapterHash:null,timestamp:AT});
}

function frozenAnnotation(id:string,content:string,baseRev:number):string {
  return JSON.stringify({op_id:"op-"+id,entity:"novel_annotation",id,base_rev:baseRev,patch:JSON.parse(content),deleted:false});
}

async function seedV17Annotations(db:SQLiteDatabase):Promise<void>{
  const clean=annotation("verified synced"),pending=annotation("pending local edit"),server=annotation("earlier server"),
    awaiting=annotation("ACK but not read back"),localConflict=annotation("conflicting local"),remoteConflict=annotation("conflicting desktop"),
    retired=annotation("retired preserved",RETIRED);
  const pendingId="3f5f8381-5989-43f7-b4bd-c7d826b75010",waitingId="3f5f8381-5989-43f7-b4bd-c7d826b75011",
    conflictId="3f5f8381-5989-43f7-b4bd-c7d826b75012",retiredId="3f5f8381-5989-43f7-b4bd-c7d826b75013";
  const rows: Array<[string,string,string,string,number,string|null,number,string|null,number,string|null]>= [
    [A,SAME_ANNOTATION,C,clean,10,clean,0,null,0,null],
    [B,SAME_ANNOTATION,C,annotation("B distinct source"),19,annotation("B distinct source"),0,null,0,null],
    [A,pendingId,C,pending,5,server,1,frozenAnnotation(pendingId,pending,5),0,null],
    [A,waitingId,C,awaiting,6,server,1,frozenAnnotation(waitingId,awaiting,6),1,null],
    [A,conflictId,C,localConflict,9,remoteConflict,1,frozenAnnotation(conflictId,localConflict,8),0,
      JSON.stringify({op_id:"op-"+conflictId,reason:"revision_mismatch",server_record:null})],
    [A,retiredId,RETIRED,retired,0,null,1,null,0,null],
  ];
  for(const [destination,id,chapter,local,rev,serverJson,dirty,op,awaitingPull,conflict] of rows){
    await db.runAsync(`INSERT INTO novel_annotations(destination,id,project_id,chapter_id,paragraph_index,local_json,local_deleted,
      server_rev,server_json,server_deleted,dirty,pending_json,awaiting_pull,conflict_json) VALUES(?,?,?,?,?,?,0,?,?,0,?,?,?,?)`,
      [destination,id,P,chapter,0,local,rev,serverJson,dirty,op,awaitingPull,conflict]);
  }
  await db.runAsync("INSERT INTO novel_annotation_cursors(destination,cursor,complete) VALUES(?,?,?)",[A,"101",0]);
  await db.runAsync("INSERT INTO novel_annotation_cursors(destination,cursor,complete) VALUES(?,?,?)",[B,"204",1]);
}

async function legacySnapshot(db:SQLiteDatabase, includeAnnotations=false){
  return {
    kv:await db.getAllAsync("SELECT * FROM kv ORDER BY key"),
    outbox:await db.getAllAsync("SELECT * FROM outbox ORDER BY op_id"),
    conflicts:await db.getAllAsync("SELECT * FROM sync_conflicts ORDER BY op_id"),
    projects:await db.getAllAsync("SELECT * FROM novel_projects ORDER BY id"),
    volumes:await db.getAllAsync("SELECT * FROM novel_volumes ORDER BY id"),
    chapters:await db.getAllAsync("SELECT * FROM novel_chapters ORDER BY id"),
    companion:await db.getAllAsync("SELECT * FROM novel_companion_snapshots ORDER BY project_id"),
    intake:await db.getAllAsync("SELECT * FROM novel_intake_submissions ORDER BY id"),
    ...(includeAnnotations?{
      annotations:await db.getAllAsync("SELECT * FROM novel_annotations ORDER BY destination,id"),
      cursors:await db.getAllAsync("SELECT * FROM novel_annotation_cursors ORDER BY destination"),
    }:{}),
  };
}

it("real v16 disk → v17 → v18 → v19 app migration preserves all existing business/KV bytes and creates empty independent annotation ledger",async()=>{
  let before!:Awaited<ReturnType<typeof legacySnapshot>>;
  await withSyntheticLegacyFile(16,async db=>{
    await seedLegacyBusiness(db);
    expect(await tableExists(db,"novel_annotations")).toBe(false);
    expect(await tableExists(db,"novel_annotation_cursors")).toBe(false);
    expect(await tableExists(db,"novel_annotation_resolutions")).toBe(false);
    before=await legacySnapshot(db);
  },async file=>{
    let db=await openMigrated(file);
    expect(await legacySnapshot(db)).toEqual(before);
    expect(await db.getAllAsync("SELECT * FROM novel_annotations")).toEqual([]); // old local unknown KV not adopted
    expect(await db.getAllAsync("SELECT * FROM novel_annotation_cursors")).toEqual([]);
    expect(await db.getAllAsync("SELECT * FROM novel_annotation_resolutions")).toEqual([]);
    expect((await db.getAllAsync<{name:string}>("PRAGMA index_list(novel_annotations)")).map(r=>r.name))
      .toContain("idx_novel_annotations_scope");
    expect(await db.getFirstAsync<{value:string}>("SELECT value FROM kv WHERE key='novel.editDrafts.v1'"))
      .toEqual({value:kvRows[0][1]});
    await closeDatabase();
    db=await openMigrated(file); // genuine closed handle and reopened disk, not idempotent getter
    expect(await legacySnapshot(db)).toEqual(before);
    expect(await db.getAllAsync("SELECT * FROM novel_annotations")).toEqual([]);
  });
});

it("real v17 disk → v18 → v19 keeps same UUID on A/B, frozen/ACK-awaiting/conflict/retired records and separate cursors; real resolution table works",async()=>{
  let before!:Awaited<ReturnType<typeof legacySnapshot>>;
  await withSyntheticLegacyFile(17,async db=>{
    await seedLegacyBusiness(db);await seedV17Annotations(db);
    expect(await tableExists(db,"novel_annotation_resolutions")).toBe(false);
    before=await legacySnapshot(db,true);
  },async file=>{
    let db=await openMigrated(file);
    expect(await legacySnapshot(db,true)).toEqual(before);
    expect(await db.getAllAsync("SELECT * FROM novel_annotation_resolutions")).toEqual([]);
    expect(await db.getAllAsync("SELECT destination,local_json FROM novel_annotations WHERE id=? ORDER BY destination",[SAME_ANNOTATION]))
      .toEqual([{destination:A,local_json:annotation("verified synced")},{destination:B,local_json:annotation("B distinct source")}]);
    const source=await db.getFirstAsync<{id:string;destination:string;local_json:string;local_deleted:number;server_rev:number;server_json:string;server_deleted:number;pending_json:string;conflict_json:string}>(
      "SELECT * FROM novel_annotations WHERE destination=? AND conflict_json IS NOT NULL",[A]);
    expect(source).not.toBeNull();
    // Actual newly migrated table accepts the existing immutable conflict
    // snapshot, without changing/deleting even one existing annotation.
    const put=()=>db.runAsync(`INSERT INTO novel_annotation_resolutions(resolution_id,destination,annotation_id,local_json,local_deleted,
      server_rev,server_json,server_deleted,pending_json,conflict_json,choice,resolved_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      ["fixture-resolution",A,source!.id,source!.local_json,source!.local_deleted,source!.server_rev,source!.server_json,source!.server_deleted,
        source!.pending_json,source!.conflict_json,"remote",AT+20]);
    await put();await expect(put()).rejects.toThrow(); // actual primary key
    const resolution=await db.getAllAsync("SELECT * FROM novel_annotation_resolutions ORDER BY resolution_id");
    await closeDatabase();
    db=await openMigrated(file);
    expect(await db.getAllAsync("SELECT * FROM novel_annotation_resolutions ORDER BY resolution_id")).toEqual(resolution);
    expect(await legacySnapshot(db,true)).toEqual(before);
  });
});

it("actual DDL failure on v18 rolls back already executed v17 tables and user_version; repaired synthetic file retries cleanly",async()=>{
  let before!:Awaited<ReturnType<typeof legacySnapshot>>;
  await withSyntheticLegacyFile(16,async db=>{
    await seedLegacyBusiness(db);
    // SQLite table/index names share one namespace. The independent old DB
    // deliberately contains this real index-name collision at migration 18;
    // v17 DDL can run before v18 fails. No fake migration function/exception.
    await db.execAsync("CREATE INDEX novel_annotation_resolutions ON kv(key)");
    before=await legacySnapshot(db);
  },async file=>{
    await expect(openDatabase()).rejects.toThrow(/novel_annotation_resolutions/i);
    expect(()=>getDatabase()).toThrow("数据库尚未打开");
    const raw=await SQLite.openDatabaseAsync(DATABASE_NAME);
    try{
      assertFixturePath(raw,file);
      expect(await readVersion(raw)).toBe(16);
      expect(await tableExists(raw,"novel_annotations")).toBe(false);
      expect(await tableExists(raw,"novel_annotation_cursors")).toBe(false);
      expect(await tableExists(raw,"novel_annotation_resolutions")).toBe(false);
      expect(await raw.getFirstAsync("SELECT name FROM sqlite_master WHERE type='index' AND name='novel_annotation_resolutions'"))
        .toEqual({name:"novel_annotation_resolutions"});
      expect(await legacySnapshot(raw)).toEqual(before);
      // Remove only the injected obstruction in this test-owned synthetic file.
      await raw.execAsync("DROP INDEX novel_annotation_resolutions");
    }finally{await raw.closeAsync();}
    const recovered=await openMigrated(file);
    expect(await legacySnapshot(recovered)).toEqual(before);
    expect(await tableExists(recovered,"novel_annotations")).toBe(true);
    expect(await tableExists(recovered,"novel_annotation_resolutions")).toBe(true);
  });
});

it("unknown future on-disk schema refuses application open before any business migration or mutation",async()=>{
  let before!:Awaited<ReturnType<typeof legacySnapshot>>;
  const future=20;
  await withSyntheticLegacyFile(19,async db=>{
    await seedLegacyBusiness(db);await seedV17Annotations(db);
    await db.execAsync("CREATE TABLE future_fixture_sentinel (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    await db.runAsync("INSERT INTO future_fixture_sentinel VALUES(?,?)",["future-held",'{"future":9007199254740993}']);
    await db.execAsync(`PRAGMA user_version=${future}`);
    before=await legacySnapshot(db,true);
  },async file=>{
    await expect(openDatabase()).rejects.toThrow(/20.*19/);
    expect(()=>getDatabase()).toThrow("数据库尚未打开");
    const raw=await SQLite.openDatabaseAsync(DATABASE_NAME);
    try{
      assertFixturePath(raw,file);
      expect(await readVersion(raw)).toBe(future);
      expect(await raw.getAllAsync("SELECT * FROM future_fixture_sentinel")).toEqual([{id:"future-held",value:'{"future":9007199254740993}'}]);
      expect(await legacySnapshot(raw,true)).toEqual(before);
      expect(await raw.getAllAsync("SELECT * FROM novel_annotation_resolutions")).toEqual([]);
    }finally{await raw.closeAsync();}
  });
});

it("v18 → v19 semantic fence leaves every table/index and historical JSON byte intact; old records acquire no inferred kind",async()=>{
  let before!:Awaited<ReturnType<typeof legacySnapshot>>,definitions!:unknown[];
  const schemaDefinitions=(db:SQLiteDatabase)=>db.getAllAsync("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name");
  await withSyntheticLegacyFile(18,async db=>{
    await seedLegacyBusiness(db);await seedV17Annotations(db);
    // Preserve a historical unknown future field as-is; the upgrade is not
    // authority to interpret it or rewrite its category.
    const key="fixture.explicit-unknown-kind";
    await db.runAsync("INSERT INTO kv(key,value) VALUES(?,?)",[key,'{"kind":"future-taxonomy","note":"opaque"}']);
    before=await legacySnapshot(db,true);definitions=await schemaDefinitions(db);
    expect(await db.getAllAsync("SELECT * FROM novel_annotation_resolutions")).toEqual([]);
  },async file=>{
    let db=await openMigrated(file);
    expect(await legacySnapshot(db,true)).toEqual(before);
    expect(await schemaDefinitions(db)).toEqual(definitions); // no DDL / added column
    expect(await db.getFirstAsync("SELECT COUNT(*) n FROM novel_annotations WHERE json_type(local_json,'$.kind') IS NOT NULL"))
      .toEqual({n:0}); // historical records are not classified from their note
    await closeDatabase();
    db=await openMigrated(file);
    expect(await schemaDefinitions(db)).toEqual(definitions);
    expect(await legacySnapshot(db,true)).toEqual(before);
  });
});
