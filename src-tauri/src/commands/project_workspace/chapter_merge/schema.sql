-- 来源与目标的身份、原稿和结果稿都保留。此账本在备份依赖序中晚于稿件/来源。
CREATE TABLE novel_chapter_merges (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  source_chapter_id TEXT NOT NULL UNIQUE,
  target_chapter_id TEXT NOT NULL,
  target_title TEXT NOT NULL,
  source_title TEXT NOT NULL,
  target_volume_title TEXT NOT NULL,
  source_volume_title TEXT NOT NULL,
  target_before_revision_id TEXT NOT NULL,
  source_before_revision_id TEXT NOT NULL,
  target_after_revision_id TEXT NOT NULL,
  separator TEXT NOT NULL CHECK (separator IN ('', char(10)||char(10))),
  join_offset_scalar INTEGER NOT NULL CHECK (join_offset_scalar >= 0),
  join_offset_utf16 INTEGER NOT NULL CHECK (join_offset_utf16 >= join_offset_scalar),
  created_at TEXT NOT NULL,
  CHECK (source_chapter_id <> target_chapter_id),
  FOREIGN KEY (source_chapter_id,project_id) REFERENCES novel_chapters(id,project_id) ON DELETE CASCADE,
  FOREIGN KEY (target_chapter_id,project_id) REFERENCES novel_chapters(id,project_id) ON DELETE CASCADE,
  FOREIGN KEY (target_before_revision_id,project_id) REFERENCES novel_manuscript_revisions(id,project_id) ON DELETE CASCADE,
  FOREIGN KEY (source_before_revision_id,project_id) REFERENCES novel_manuscript_revisions(id,project_id) ON DELETE CASCADE,
  FOREIGN KEY (target_after_revision_id,project_id) REFERENCES novel_manuscript_revisions(id,project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_chapter_merges_target ON novel_chapter_merges(project_id,target_chapter_id,created_at);

CREATE VIEW novel_active_chapters AS
SELECT c.* FROM novel_chapters c
WHERE NOT EXISTS(SELECT 1 FROM novel_chapter_merges m WHERE m.source_chapter_id=c.id);

ALTER TABLE novel_chapter_source_provenance ADD COLUMN sync_block_reason TEXT NOT NULL DEFAULT ''
  CHECK (sync_block_reason IN ('','chapter_merge'));

CREATE TRIGGER novel_chapter_merges_immutable BEFORE UPDATE ON novel_chapter_merges
BEGIN SELECT RAISE(ABORT,'合章记录不可修改'); END;

CREATE TRIGGER novel_chapter_merges_revision_scope BEFORE INSERT ON novel_chapter_merges
WHEN NOT EXISTS(SELECT 1 FROM novel_manuscript_revisions WHERE id=NEW.target_before_revision_id
   AND chapter_id=NEW.target_chapter_id AND project_id=NEW.project_id)
 OR NOT EXISTS(SELECT 1 FROM novel_manuscript_revisions WHERE id=NEW.source_before_revision_id
   AND chapter_id=NEW.source_chapter_id AND project_id=NEW.project_id)
 OR NOT EXISTS(SELECT 1 FROM novel_manuscript_revisions WHERE id=NEW.target_after_revision_id
   AND chapter_id=NEW.target_chapter_id AND project_id=NEW.project_id)
BEGIN SELECT RAISE(ABORT,'合章稿件版本与章节不一致'); END;

CREATE TRIGGER novel_merged_source_readonly BEFORE UPDATE ON novel_chapters
WHEN EXISTS(SELECT 1 FROM novel_chapter_merges WHERE source_chapter_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'合章来源只读，请在目标章节继续编辑'); END;

-- 父项目已删除时允许级联；备份先清账本，再按既有逆依赖序清表。
CREATE TRIGGER novel_merge_chapter_preserved BEFORE DELETE ON novel_chapters
WHEN EXISTS(SELECT 1 FROM workspace_projects WHERE id=OLD.project_id)
 AND EXISTS(SELECT 1 FROM novel_chapter_merges WHERE source_chapter_id=OLD.id OR target_chapter_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'章节含合章历史，不能单独删除'); END;

CREATE TRIGGER novel_merge_revision_preserved BEFORE DELETE ON novel_manuscript_revisions
WHEN EXISTS(SELECT 1 FROM workspace_projects WHERE id=OLD.project_id)
 AND EXISTS(SELECT 1 FROM novel_chapter_merges WHERE target_before_revision_id=OLD.id
   OR source_before_revision_id=OLD.id OR target_after_revision_id=OLD.id OR source_chapter_id=OLD.chapter_id)
BEGIN SELECT RAISE(ABORT,'正文版本被合章历史引用，不能删除'); END;

-- 现有扫描器可重绑同内容且唯一的移动文件。来源基线、关联章与冻结状态保留。
CREATE TRIGGER novel_merge_source_sync_readonly BEFORE UPDATE OF
  id,project_id,chapter_id,provenance_kind,source_label,section_key,parser_id,parser_version,
  last_imported_source_hash,last_synced_chapter_hash,imported_at,sync_enabled,sync_block_reason,created_at
ON novel_chapter_source_provenance
WHEN OLD.sync_block_reason='chapter_merge'
BEGIN SELECT RAISE(ABORT,'合章来源已停用文件同步'); END;

CREATE TRIGGER novel_merge_source_preserved BEFORE DELETE ON novel_chapter_source_provenance
WHEN OLD.sync_block_reason='chapter_merge'
 AND EXISTS(SELECT 1 FROM workspace_projects WHERE id=OLD.project_id)
 AND EXISTS(SELECT 1 FROM novel_chapter_merges WHERE source_chapter_id=OLD.chapter_id OR target_chapter_id=OLD.chapter_id)
BEGIN SELECT RAISE(ABORT,'合章来源溯源记录必须保留'); END;
