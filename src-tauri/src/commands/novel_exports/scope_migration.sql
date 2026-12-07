-- 旧交付批次只能由全书入口创建。新批次保留请求范围，供历史展示和离线重放校验。
ALTER TABLE novel_exports ADD COLUMN scope_kind TEXT NOT NULL DEFAULT 'book'
  CHECK (scope_kind IN ('book', 'selection'));
