/// v128：浏览器分区实体 + 网址归组 / 手动排序字段。
///
/// 纯追加：
/// - 旧网址迁移后 `browser_group_id = NULL`（未分组），`browser_sort_order = 0`；
/// - 不按域名自动改名称、不自动归类；
/// - `ON DELETE SET NULL` 保证删除分区时网址行保留。
pub const MIGRATION_128: (i64, &'static str) = (
    128,
    r#"
CREATE TABLE browser_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  icon_key TEXT NOT NULL DEFAULT 'globe',
  color_token TEXT NOT NULL DEFAULT 'neutral',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_browser_groups_order
  ON browser_groups(sort_order, created_at);
CREATE INDEX idx_browser_groups_name
  ON browser_groups(name COLLATE NOCASE);

ALTER TABLE navigation_targets
  ADD COLUMN browser_group_id TEXT
  REFERENCES browser_groups(id) ON DELETE SET NULL
  CHECK (target_type = 'url' OR browser_group_id IS NULL);
ALTER TABLE navigation_targets
  ADD COLUMN browser_sort_order INTEGER NOT NULL DEFAULT 0
  CHECK (target_type = 'url' OR browser_sort_order = 0);

CREATE INDEX idx_nav_targets_browser_group
  ON navigation_targets(browser_group_id, browser_sort_order, display_name);
"#,
);
