"""验证选章交付 v142 迁移，以及历史和当前备份的恢复。只使用验收数据库的副本。"""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
from tempfile import mkdtemp


def read_database(database):
    return closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True))


def inspect(database):
    with read_database(database) as connection:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        assert not connection.execute("PRAGMA foreign_key_check").fetchall(), database
        scopes = connection.execute(
            "SELECT id,scope_kind FROM novel_exports ORDER BY id"
        ).fetchall() if version >= 142 else []
        records = connection.execute("""
            SELECT id,project_id,project_name,relative_path,format,encoding,
                   content_sha256,byte_count,chapter_count FROM novel_exports ORDER BY id
        """).fetchall()
        manifest = connection.execute("""
            SELECT export_id,project_id,position,chapter_id,chapter_title,volume_id,volume_title,
                   revision_id,revision_no,content_sha256
            FROM novel_export_chapters ORDER BY export_id,position
        """).fetchall()
        feedback = connection.execute("""
            SELECT r.export_id,f.id,f.chapter_id,f.body,f.issue_id,i.revision_id
            FROM novel_beta_read_feedback f
            JOIN novel_beta_read_rounds r ON r.id=f.round_id AND r.project_id=f.project_id
            LEFT JOIN novel_review_issues i ON i.id=f.issue_id AND i.project_id=f.project_id
            ORDER BY f.id
        """).fetchall()
    return version, scopes, records, manifest, feedback


def copy_database(source, directory):
    directory.mkdir()
    with read_database(source) as original, closing(sqlite3.connect(directory / "task-dock.db")) as replica:
        original.backup(replica)


def agentctl(binary, directory, *arguments):
    directory.mkdir(exist_ok=True)
    env = {**os.environ, "TASK_DOCK_DATA_DIR": str(directory), "TASKDOCK_DB_PATH": str(directory / "task-dock.db")}
    env.pop("TASKDOCK_AGENT_TOKEN", None)
    result = subprocess.run(
        [str(binary.resolve()), "--agentctl", *map(str, arguments)], env=env,
        check=True, capture_output=True, timeout=120,
    )
    return json.loads(result.stdout.decode("utf-8"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--legacy-gui", type=Path, required=True)
    parser.add_argument("--legacy-db", type=Path, required=True)
    parser.add_argument("--selected-gui", type=Path, required=True)
    parser.add_argument("--selected-db", type=Path, required=True)
    args = parser.parse_args()
    output = Path("tmp/acceptance/novel-selected-text-export").resolve()
    output.mkdir(parents=True, exist_ok=True)
    work = Path(mkdtemp(prefix="storage-", dir=output))

    old_version, _, old_records, old_manifest, old_feedback = inspect(args.legacy_db)
    assert old_version == 141 and old_records and old_manifest and old_feedback, "需要有交付与试读的 v141 测试库"
    old_directory = work / "v141-copy"
    copy_database(args.legacy_db, old_directory)
    old_backup = work / "v141-quick.json"
    agentctl(args.legacy_gui, old_directory, "backup", "quick", old_backup)
    assert inspect(old_directory / "task-dock.db")[0] == 141

    old_after = 142, [(row[0], "book") for row in old_records], old_records, old_manifest, old_feedback
    agentctl(args.selected_gui, old_directory, "backup", "quick", work / "upgraded-quick.json")
    assert inspect(old_directory / "task-dock.db") == old_after
    old_restore = work / "restore-v141"
    agentctl(args.selected_gui, old_restore, "restore", old_backup)
    assert inspect(old_restore / "task-dock.db") == old_after

    selected = inspect(args.selected_db)
    version, scopes, _, chapters, feedback = selected
    selection_ids = {record_id for record_id, scope in scopes if scope == "selection"}
    assert version == 142 and selection_ids, "需要有实际选章交付的 v142 测试库"
    assert any(chapter[0] in selection_ids for chapter in chapters)
    assert any(row[0] in selection_ids and row[4] and row[5] for row in feedback), "需要已绑定选章稿原版本的试读审校关系"
    selected_directory = work / "v142-copy"
    copy_database(args.selected_db, selected_directory)
    restores = []
    for mode in ("quick", "full"):
        archive = work / f"v142-{mode}.json"
        exported = agentctl(args.selected_gui, selected_directory, "backup", mode, archive)
        destination = work / f"restore-{mode}"
        agentctl(args.selected_gui, destination, "restore", archive)
        assert inspect(destination / "task-dock.db") == selected
        restores.append({"mode": mode, "sha256": exported["sha256"], "recordsAndLinksMatch": True})

    evidence = {
        "status": "passed",
        "guiSha256": hashlib.sha256(args.selected_gui.read_bytes()).hexdigest(),
        "upgrade": {"from": 141, "to": 142, "legacyBookBatches": len(old_records)},
        "v141BackupWithoutScopeRestored": True,
        "selectedBatches": len(selection_ids),
        "restores": restores,
    }
    result = work / "evidence.json"
    result.write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8")
    print(result)


if __name__ == "__main__":
    main()
