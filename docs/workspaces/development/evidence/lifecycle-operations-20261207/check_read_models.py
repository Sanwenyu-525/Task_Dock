"""Exercise the exact bounded graph/statistics SQL against isolated SQLite, not native Rust/IPC."""
from pathlib import Path
import re
import sqlite3

root = Path(__file__).resolve().parents[5]
sources = root / "src-tauri/src/development_lifecycle"
graph = (sources / "graph/artifacts.rs").read_text(encoding="utf-8")
quality = (sources / "quality_queue.rs").read_text(encoding="utf-8")
db = sqlite3.connect(":memory:")
db.executescript("""
CREATE TABLE planning_features(id,project_id,status,completed_at);
CREATE TABLE planning_activity(id,project_id,feature_id,kind,old_status,new_status,created_at);
CREATE TABLE development_feature_reviews(id,workspace_project_id,feature_id,feature_revision,created_at);
CREATE TABLE development_releases(id,workspace_project_id,version,status,created_at,items_json);
CREATE TABLE dws_task_links(id,project_id,task_id,build_id,acceptance_record_id,updated_at);
CREATE TABLE dev_acceptance_records(id,subject_kind,subject_id,summary,created_at,verdict);
CREATE TABLE agent_operations(id,project_id,resource_kind,resource_id,actor_kind,status,action,updated_at);
CREATE TABLE planning_projects(id,workspace_project_id);
CREATE TABLE collab_issues(id,project_id,workspace_project_id);
CREATE TABLE collab_evidence(id,project_id,subject_id,subject_kind,title,workspace_project_id,created_at);
CREATE TABLE development_release_retros(id,release_id,issue_id,planning_project_id,created_at);
INSERT INTO planning_features VALUES('f1','p1','completed','2026-12-07T04:00:00Z'),('f2','p1','completed',NULL);
INSERT INTO planning_activity VALUES('start','p1','f1','status_change','planned','in_progress','2026-12-07T00:00:00Z'),
  ('redo','p1','f1','status_change','review','in_progress','2026-12-07T02:00:00Z'),
  ('other','p2','f1','status_change','review','in_progress','2026-12-06T00:00:00Z');
INSERT INTO development_feature_reviews VALUES('review-a','a','f1',1,'2026-12-07'),('review-b','b','f1',1,'2026-12-06');
INSERT INTO development_releases VALUES('release-a','a','1.0','published','2026-12-07','[{"kind":"feature","id":"f1"}]'),
  ('release-b','b','1.0','published','2026-12-07','[{"kind":"feature","id":"f1"}]');
INSERT INTO dws_task_links VALUES('build-scope','a','t1','build-101','ticket','2026-12-07'),
 ('foreign','b','t1','foreign-build','','2026-12-07');
INSERT INTO dev_acceptance_records VALUES('ticket','task','t1','manual','2026-12-07','pass'),
 ('unscoped','task','t1','unscoped','2026-12-07','fail');
INSERT INTO agent_operations VALUES('op','a','task','t1','agent','committed','update_task','2026-12-07'),
 ('sys','a','task','t1','system','committed','update_task','2026-12-07');
INSERT INTO planning_projects VALUES('p1','a'), ('pw','b');
INSERT INTO collab_issues VALUES('i1','p1','a');
INSERT INTO collab_evidence VALUES('collab-a','p1','i1','bug','test','a','2026-12-07'),
 ('foreign','pw','i1','bug','test','b','2026-12-07');
INSERT INTO development_release_retros VALUES('retro-a','release-a','i1','p1','2026-12-07'),
 ('retro-b','release-b','i1','p1','2026-12-07');
""")

def actual(kind):
    match = re.search(r'"%s" => "([^"]+)"' % kind, graph)
    assert match, kind
    return match[1]

assert {row[1] for row in db.execute(actual("feature"), ("a", "f1", 20))} == {"review-a", "release-a"}
assert len(db.execute(actual("feature"), ("a", "f1", 1)).fetchall()) == 1
assert {row[1] for row in db.execute(actual("task"), ("a", "t1", 20))} == {"build-scope", "ticket", "op"}
assert {row[1] for row in db.execute(actual("issue"), ("a", "i1", 20))} == {"retro-a", "collab-a"}

stat = re.search(r'"(WITH history AS .*?FROM measured)"', quality, re.S)[1]
hours, sample, reworks, eligible = db.execute(stat, ('["f1","f2"]',)).fetchone()
assert abs(hours - 4) < 0.001
assert (sample, reworks, eligible) == (1, 1, 1)
assert db.execute(stat, ('["f2"]',)).fetchone() == (None, 0, None, 0)
print("SQLite:", sqlite3.sqlite_version, "| 7 assertions passed; exact source queries")

