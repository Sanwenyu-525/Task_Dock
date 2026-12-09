-- v157：Wiki 页面与原始知识文档独立存储；slug 在同一知识库内唯一。
CREATE TABLE knowledge_pages (
  id TEXT PRIMARY KEY NOT NULL,
  kb_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  page_type TEXT NOT NULL
    CHECK (page_type IN ('source','entity','concept','topic','query')),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','archived')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (kb_id, slug)
);
CREATE INDEX idx_knowledge_pages_kb_updated
  ON knowledge_pages(kb_id, updated_at DESC, id);
CREATE INDEX idx_knowledge_pages_kb_type
  ON knowledge_pages(kb_id, page_type, updated_at DESC, id);
CREATE INDEX idx_knowledge_pages_kb_status
  ON knowledge_pages(kb_id, status, updated_at DESC, id);
