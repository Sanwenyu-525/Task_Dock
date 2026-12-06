-- v131：外部资产元数据、可追溯发布状态和作用域/Token 定义唯一性。
DROP INDEX idx_component_sources_root;
UPDATE component_sources SET project_id = NULL WHERE scope = 'global';
-- 旧版按路径原文判重。同一目录仅变更大小写再登记会产生两条合法记录；
-- 保留最近更新的绑定，其他来源转为待重绑，来源身份、缓存和既有错误仍可查看。
WITH ranked_roots AS (
  SELECT id, row_number() OVER (
    PARTITION BY root_path COLLATE NOCASE, scope, project_id
    ORDER BY updated_at DESC, created_at DESC, id ASC
  ) AS binding_rank
  FROM component_sources
  WHERE root_path IS NOT NULL AND scope IN ('global', 'project')
)
UPDATE component_sources
SET last_error = COALESCE(NULLIF(last_error, '') || char(10), '')
      || '目录与同作用域中的其他组件源重复，已解除原目录绑定：' || root_path,
    root_path = NULL
WHERE id IN (SELECT id FROM ranked_roots WHERE binding_rank > 1);
CREATE UNIQUE INDEX idx_component_sources_global_root
  ON component_sources(root_path COLLATE NOCASE) WHERE root_path IS NOT NULL AND scope = 'global';
CREATE UNIQUE INDEX idx_component_sources_project_root
  ON component_sources(root_path COLLATE NOCASE, project_id) WHERE root_path IS NOT NULL AND scope = 'project';
ALTER TABLE component_sources ADD COLUMN published_scan_id TEXT;
ALTER TABLE component_sources ADD COLUMN published_scan_at TEXT;
ALTER TABLE component_sources ADD COLUMN published_status TEXT CHECK (published_status IN ('complete','partial'));
UPDATE component_sources SET published_scan_id = last_scan_id, published_scan_at = last_scan_at,
  published_status = 'partial'
  WHERE last_scan_id IS NOT NULL;
ALTER TABLE component_entries ADD COLUMN asset_metadata_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE component_scan_runs ADD COLUMN report_json TEXT NOT NULL DEFAULT '{}';

-- Token 是源码定义而非运行时最终值；同名 Token 在不同文件/选择器下分别保留。
CREATE TABLE component_tokens_v131 (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  token_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('color','typography','spacing','radius','shadow','motion','other')),
  raw_value TEXT NOT NULL DEFAULT '',
  theme_name TEXT,
  selector TEXT NOT NULL DEFAULT ':root',
  definition_key TEXT NOT NULL DEFAULT '',
  relative_file_path TEXT NOT NULL,
  line INTEGER,
  content_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE (source_id, definition_key)
);
INSERT INTO component_tokens_v131
  (id,source_id,token_name,category,raw_value,theme_name,selector,definition_key,relative_file_path,line,content_hash,updated_at)
SELECT id,source_id,token_name,category,raw_value,theme_name,COALESCE(theme_name,'<legacy-unresolved>'),
  relative_file_path || '#' || COALESCE(theme_name,'<legacy-unresolved>') || '#' || token_name || '#' || COALESCE(line,-1) || '#' || content_hash,
  relative_file_path,line,content_hash,updated_at
FROM component_tokens AS token
WHERE rowid = (SELECT latest.rowid FROM component_tokens AS latest
  WHERE latest.source_id = token.source_id AND latest.token_name = token.token_name
    AND latest.theme_name IS token.theme_name AND latest.relative_file_path = token.relative_file_path
    AND latest.line IS token.line AND latest.content_hash = token.content_hash
  ORDER BY latest.updated_at DESC, latest.rowid DESC LIMIT 1);
DROP TABLE component_tokens;
ALTER TABLE component_tokens_v131 RENAME TO component_tokens;
CREATE INDEX idx_component_tokens_source ON component_tokens(source_id, category);
-- 旧备份没有新增列：插入后补定义身份，重复的旧根 Token 保留最后一条。
CREATE TRIGGER component_tokens_legacy_definition AFTER INSERT ON component_tokens
WHEN NEW.definition_key = ''
BEGIN
  UPDATE OR REPLACE component_tokens SET selector = COALESCE(NEW.theme_name, '<legacy-unresolved>'),
    definition_key = NEW.relative_file_path || '#' || COALESCE(NEW.theme_name, '<legacy-unresolved>') || '#' || NEW.token_name || '#' || COALESCE(NEW.line,-1) || '#' || NEW.content_hash
  WHERE id = NEW.id;
END;
