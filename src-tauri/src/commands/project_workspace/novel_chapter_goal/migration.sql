-- 未设置目标保留 NULL；独立计版避免正文自动保存使目标表单无故冲突。
ALTER TABLE novel_chapters ADD COLUMN target_words INTEGER
  CHECK (target_words IS NULL OR target_words BETWEEN 1 AND 50000000);
ALTER TABLE novel_chapters ADD COLUMN goal_revision INTEGER NOT NULL DEFAULT 0
  CHECK (goal_revision >= 0);
