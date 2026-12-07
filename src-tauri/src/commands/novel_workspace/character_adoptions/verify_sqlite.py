"""Run v144 DDL and production read SQL on an in-memory clone; never mutate the input DB."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import uuid

HERE = Path(__file__).resolve().parent


def connect_baseline(database):
    conn = sqlite3.connect(":memory:")
    if database:
        with sqlite3.connect(Path(database).resolve().as_uri() + "?mode=ro", uri=True) as original:
            original.backup(conn)
    else:
        conn.executescript("""
            CREATE TABLE workspace_projects(
                id TEXT PRIMARY KEY, name TEXT, kind TEXT, status TEXT,
                created_at TEXT, updated_at TEXT);
            CREATE TABLE notes(
                id TEXT PRIMARY KEY, title TEXT, content TEXT, revision INTEGER,
                created_at TEXT, updated_at TEXT);
            CREATE TABLE workspace_resource_links(
                id TEXT PRIMARY KEY, project_id TEXT REFERENCES workspace_projects(id) ON DELETE CASCADE,
                kind TEXT, target TEXT, label TEXT, note TEXT, created_at TEXT, updated_at TEXT);
            CREATE TABLE novel_characters(
                id TEXT PRIMARY KEY, project_id TEXT REFERENCES workspace_projects(id) ON DELETE CASCADE,
                name TEXT, created_at TEXT, updated_at TEXT);
            CREATE TABLE legacy_marker(id TEXT PRIMARY KEY, value BLOB);
            INSERT INTO legacy_marker VALUES ('prior-row', X'000102FF');
            PRAGMA user_version=143;
        """)
        conn.executescript((HERE.parent.parent / "novel_story_planning" /
                            "brief_adoptions_migration.sql").read_text(encoding="utf-8"))
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def snapshots(conn):
    tables = conn.execute(
        "SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).fetchall()
    result = {}
    for table, schema in tables:
        name = '"' + table.replace('"', '""') + '"'
        encoded = [json.dumps(row, ensure_ascii=False, sort_keys=True,
                             default=lambda blob: {"blob": blob.hex()})
                   for row in conn.execute(f"SELECT * FROM {name}")]
        digest = hashlib.sha256("\n".join(sorted(encoded)).encode()).hexdigest()
        result[table] = {"schema": schema, "rows": len(encoded), "sha256": digest}
    return result


def production_queries():
    text = (HERE / "reads.rs").read_text(encoding="utf-8")
    history = re.search(r'let sql = format!\(\s*"([\s\S]*?)"\s*\);', text)
    note = re.search(r'"(SELECT a\.note_id FROM novel_character_adoptions[\s\S]*?)"', text)
    assert history and note, "production read SQL not found"
    return history.group(1), note.group(1)


def run(database):
    conn = connect_baseline(database)
    before = snapshots(conn)
    assert "novel_character_adoptions" not in before, "input must precede v144"
    conn.executescript((HERE / "migration.sql").read_text(encoding="utf-8"))
    conn.execute("PRAGMA user_version=144")
    after = snapshots(conn)
    assert all(after[name] == snapshot for name, snapshot in before.items())
    assert set(after) - set(before) == {"novel_character_adoptions"}
    parents = conn.execute("PRAGMA foreign_key_list(novel_character_adoptions)").fetchall()
    assert len(parents) == 1 and parents[0][2] == "workspace_projects" and parents[0][6] == "CASCADE"
    checks = ["migration_preserves_every_prior_table_row_and_schema", "project_is_only_strong_foreign_key"]

    token = uuid.uuid4().hex
    project, other, character, second, note, link = [token + x for x in "pocdnl"]
    stamp = "2026-12-07T01:00:00Z"
    for pid in (project, other):
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?)",
                     (pid, "test", "novel", "active", stamp, stamp))
    conn.execute("INSERT INTO notes(id,title,content,revision,created_at,updated_at) VALUES (?,?,?,?,?,?)",
                 (note, "原始调研", "当时的原文", 1, stamp, stamp))
    conn.execute("""INSERT INTO workspace_resource_links
        (id,project_id,kind,target,label,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)""",
                 (link, project, "note", note, "调研", "", stamp, stamp))
    for cid in (character, second):
        conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES (?,?,?,?,?)",
                     (cid, project, "人物", stamp, stamp))
    insert_sql = """INSERT INTO novel_character_adoptions
        (id,project_id,character_id,character_name,character_revision,link_id,note_id,note_title,
         note_revision,field,source_excerpts,applied_text,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"""
    def insert(rid, cid=character, field="background"):
        conn.execute(insert_sql, (rid, project, cid, "当时人物名", 1, link, note, "原始调研",
                                  1, field, '["当时的原文"]', "作者判断", stamp))
    ids = [token + str(i) for i in range(3)]
    insert(ids[0])
    insert(ids[1])
    insert(ids[2], second)
    history_sql, note_sql = production_queries()
    def history(pid=project, cid=None, limit=201, offset=0, readable_notes=None):
        clause = "AND a.character_id=?4" if cid is not None else "AND ?4 IS NULL"
        return conn.execute(history_sql.replace("{filter}", clause),
                            (pid, limit, offset, cid, readable_notes)).fetchall()
    assert len(history()) == 3
    assert len(history(cid=character)) == 2
    assert history(other) == []
    assert history(readable_notes="[]") == []
    assert len(history(readable_notes=json.dumps([note]))) == 3
    assert history(cid=character, limit=1, offset=1)[0][0] == ids[0]
    assert conn.execute(note_sql, (other, ids[0])).fetchone() is None
    checks.append("production_history_sql_project_character_filter_and_pagination")

    conn.execute("UPDATE notes SET title='当前调研',content='更新的原文',revision=2 WHERE id=?", (note,))
    row = history(cid=character)[0]
    assert row[7] == 1 and row[8] == "原始调研" and row[10] == '["当时的原文"]' and row[13] == 1
    current_id = conn.execute(note_sql, (project, ids[0])).fetchone()[0]
    assert conn.execute("SELECT revision FROM notes WHERE id=?", (current_id,)).fetchone()[0] == 2
    conn.execute("DELETE FROM novel_characters WHERE id=?", (character,))
    assert len(history(cid=character)) == 2
    assert all(row[4] == 0 and row[13] == 1 for row in history(cid=character))
    checks.extend(["note_updates_preserve_recorded_version_title_and_excerpt",
                   "deleted_character_history_remains_readable_in_project"])

    conn.execute("SAVEPOINT note_delete")
    conn.execute("DELETE FROM notes WHERE id=?", (note,))
    assert all(row[13] == 0 for row in history())
    assert conn.execute(note_sql, (project, ids[0])).fetchone() is None
    conn.execute("ROLLBACK TO note_delete")
    conn.execute("RELEASE note_delete")
    conn.execute("DELETE FROM workspace_resource_links WHERE id=?", (link,))
    conn.execute("""INSERT INTO workspace_resource_links
        (id,project_id,kind,target,label,note,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)""",
                 (token + "new-link", project, "note", note, "调研", "", stamp, stamp))
    assert all(row[13] == 0 for row in history())
    assert conn.execute(note_sql, (project, ids[0])).fetchone() is None
    checks.extend(["deleted_note_disables_current_read_without_erasing_history",
                   "relinking_same_note_does_not_reauthorize_original_link"])

    try:
        conn.execute("UPDATE novel_character_adoptions SET applied_text='改写' WHERE id=?", (ids[0],))
        raise AssertionError("immutable history update accepted")
    except sqlite3.IntegrityError:
        pass
    try:
        insert(token + "unsupported", field="name")
        raise AssertionError("unsupported field accepted")
    except sqlite3.IntegrityError:
        pass
    checks.append("immutable_history_and_field_whitelist")
    conn.commit()
    with sqlite3.connect(":memory:") as recovered:
        conn.backup(recovered)
        original_rows = conn.execute("SELECT * FROM novel_character_adoptions ORDER BY id").fetchall()
        assert recovered.execute("SELECT * FROM novel_character_adoptions ORDER BY id").fetchall() == original_rows
    checks.append("sqlite_backup_roundtrip_preserves_weak_history")
    conn.execute("DELETE FROM workspace_projects WHERE id=?", (project,))
    assert history() == []
    assert conn.execute("SELECT COUNT(*) FROM notes WHERE id=?", (note,)).fetchone()[0] == 1
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    checks.append("project_delete_cascades_history_and_preserves_source_note")

    backup_schema = (HERE.parent.parent / "backup" / "schema.rs").read_text(encoding="utf-8")
    assert len(re.findall(r'^\s*"novel_character_adoptions",', backup_schema, re.M)) == 1
    assert re.search(r'rule!\(\s*"novel_character_adoptions",\s*"core",\s*"all",\s*1956,'
                     r'\s*&\["workspace_projects"\],\s*true\s*\)', backup_schema)
    checks.append("application_backup_registry_core_all_and_project_dependency")
    return {"ok": True, "baseline": str(Path(database).resolve()) if database else "minimal_v143_fixture",
            "priorTablesChecked": len(before), "checks": checks,
            "scope": "SQLite DDL, production read SQL, weak references and registry; Rust IPC and application backup execution are not covered"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", help="Existing pre-v144 database; cloned read-only in memory")
    parser.add_argument("--output", help="Optional evidence JSON path")
    args = parser.parse_args()
    evidence = run(args.database)
    encoded = json.dumps(evidence, ensure_ascii=False, indent=2)
    if args.output:
        Path(args.output).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output).write_text(encoded + "\n", encoding="utf-8")
    print(encoded)
