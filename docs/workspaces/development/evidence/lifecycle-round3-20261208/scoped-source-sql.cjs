const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const context = readFileSync('src-tauri/src/commands/context.rs', 'utf8');
const projection = readFileSync('src-tauri/src/development_lifecycle/mod.rs', 'utf8');
const capture = (source, pattern) => {
  const result = source.match(pattern);
  assert.ok(result);
  return result[1].replaceAll('?1', ':root').replaceAll('?2', ':task').replaceAll('?3', ':plan');
};
const agentsSql = capture(context, /const LIFECYCLE_AGENTS_SQL: &str = "([\s\S]+?)";/);
const formalSql = capture(projection, /"(SELECT EXISTS\(SELECT 1 FROM workspace_task_links[\s\S]+?)",/);
const db = new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE dws_task_links(project_id,task_id,handoff_pack_id,acceptance_record_id);
  CREATE TABLE dev_handoff_packs(id,task_id,agent_source_id,agent_session_external_id);
  CREATE TABLE dev_acceptance_records(id,subject_kind,subject_id,agent_source_id,agent_session_external_id);
  CREATE TABLE agent_sources(id,display_name);
  CREATE TABLE agent_sessions(source_id,external_id,title,status,last_seen_at,origin);
  CREATE TABLE workspace_task_links(project_id,task_id);
  CREATE TABLE task_plan_links(project_id,task_id,phase_id,milestone_id);
  CREATE TABLE planning_milestones(id,project_id);
  CREATE TABLE planning_projects(id,workspace_project_id,archived);
  INSERT INTO workspace_task_links VALUES ('b','t');
  INSERT INTO task_plan_links VALUES ('a','t','ma',NULL);
  INSERT INTO planning_milestones VALUES ('ma','archive');
  INSERT INTO planning_projects VALUES ('archive','a',1),('other','b',0);
  INSERT INTO dws_task_links VALUES ('a','t','ha','bad'),('b','t',NULL,'ab'),('a','t','demo',NULL);
  INSERT INTO dev_handoff_packs VALUES ('ha','t','src','a-only'),('demo','t','src','demo');
  INSERT INTO dev_acceptance_records VALUES ('ab','task','t','src','b-only'),('bad','task','different','src','b-only');
  INSERT INTO agent_sources VALUES ('src','Agent');
  INSERT INTO agent_sessions VALUES
    ('src','a-only','A','idle','2026-12-05','real'),('src','b-only','B','idle','2026-12-06','real'),
    ('src','demo','Sample','idle','2026-12-07','demo'),('src','global','Global','idle','2026-12-05','real');
`);
const formal = (root, plan = null) => Number(Object.values(db.prepare(formalSql).get({root, task:'t', plan}))[0]);
const sessions = root => db.prepare(agentsSql).all({root, task:'t'}).map(row => row.external_id);
const count = root => Number(db.prepare(`SELECT COUNT(*) AS count FROM (${agentsSql})`).get({root, task:'t'}).count);
assert.equal(formal('a','archive'), 1);
assert.equal(formal('a','other'), 0);
assert.equal(formal('b'), 1);
assert.equal(formal('no-link'), 0);
assert.deepEqual(sessions('a'), ['a-only']);
assert.deepEqual(sessions('b'), ['b-only']);
assert.deepEqual(sessions('no-link'), []);
assert.equal(count('a'), 1);
assert.equal(count('b'), 1);
assert.equal(count('no-link'), 0);
db.exec(`DELETE FROM task_plan_links WHERE project_id='a'`);
assert.equal(formal('a','archive'), 0);
assert.equal(formal('a'), 0);
assert.equal(formal('b'), 1);
const session = db.prepare("INSERT INTO agent_sessions VALUES ('src', ?, 'Bound session', 'idle', '2026-12-08', 'real')");
const pack = db.prepare("INSERT INTO dev_handoff_packs VALUES (?, 't', 'src', ?)");
const link = db.prepare("INSERT INTO dws_task_links VALUES ('b', 't', ?, NULL)");
for (let i = 0; i < 51; i++) {
  const id = `scoped-${String(i).padStart(2, '0')}`;
  session.run(id);
  pack.run(id, id);
  link.run(id);
}
assert.equal(count('b'), 52);
const limited = db.prepare(`${agentsSql} ORDER BY s.last_seen_at DESC,s.source_id,s.external_id LIMIT 50`).all({root:'b', task:'t'});
assert.equal(limited.length, 50);
assert.equal(limited[0].external_id, 'scoped-00');
assert.equal(count('a'), 1);
db.close();
console.log('17 SQLite assertions passed (production query text, minimal in-memory fixture; not Rust integration)');
