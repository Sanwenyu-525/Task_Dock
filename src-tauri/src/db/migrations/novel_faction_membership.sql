-- v160: 势力归属用稳定 ID；faction 继续保存作者原文，改名不回写或认领人物。
ALTER TABLE novel_characters ADD COLUMN faction_entry_id TEXT
    REFERENCES novel_worldview_entries(id) ON DELETE SET NULL
    CHECK (faction_entry_id IS NULL OR trim(faction_entry_id) <> '');

CREATE INDEX idx_novel_characters_faction_entry
    ON novel_characters(faction_entry_id, project_id, sort_order, created_at, id);

-- Unicode White_Space 固定集合（25 码点）；与 Rust normalize_faction_name 的测试统一。
CREATE INDEX idx_novel_worldview_faction_name_key
    ON novel_worldview_entries(project_id,
       trim(name,char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)))
    WHERE kind='faction';

CREATE TRIGGER novel_character_faction_insert_guard
BEFORE INSERT ON novel_characters
WHEN NEW.faction_entry_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM novel_worldview_entries
    WHERE id = NEW.faction_entry_id AND project_id = NEW.project_id AND kind = 'faction'
)
BEGIN
    SELECT RAISE(ABORT, '人物所属势力必须是同项目的势力条目');
END;

CREATE TRIGGER novel_character_faction_update_guard
BEFORE UPDATE OF faction_entry_id, project_id ON novel_characters
WHEN NEW.faction_entry_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM novel_worldview_entries
    WHERE id = NEW.faction_entry_id AND project_id = NEW.project_id AND kind = 'faction'
)
BEGIN
    SELECT RAISE(ABORT, '人物所属势力必须是同项目的势力条目');
END;

CREATE TRIGGER novel_worldview_faction_kind_guard
BEFORE UPDATE OF kind, project_id ON novel_worldview_entries
WHEN (NEW.kind <> 'faction' OR NEW.project_id <> OLD.project_id) AND EXISTS (
    SELECT 1 FROM novel_characters WHERE faction_entry_id = OLD.id
)
BEGIN
    SELECT RAISE(ABORT, '请先解除人物所属势力再修改势力类型或项目');
END;

-- 只在升级时认领同项目唯一精确匹配；每次索引查询最多读两条，歧义不扫描整组。
UPDATE novel_characters AS character
SET faction_entry_id = (
    SELECT CASE WHEN COUNT(*) = 1 THEN MIN(id) END FROM (
        SELECT entry.id FROM novel_worldview_entries AS entry
        WHERE entry.project_id = character.project_id AND entry.kind = 'faction'
          AND trim(entry.name,char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288))
            = trim(character.faction,char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288))
        LIMIT 2
    )
)
WHERE trim(character.faction,char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)) <> '';
