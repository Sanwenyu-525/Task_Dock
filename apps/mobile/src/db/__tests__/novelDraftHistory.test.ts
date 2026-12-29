// 草稿历史持久层：真实隔离 Node SQLite；保留原设置、去重、裁剪、发送、恢复断言。
import { beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, openDatabase } from "../database";
import { getSetting, setSetting } from "../kv";

import {
  getChapterDraftHistory,
  getNovelDraftHistoryMap,
  getNovelDraftHistorySettings,
  markNovelDraftHistorySent,
  NOVEL_DRAFT_HISTORY_KEY,
  NOVEL_DRAFT_HISTORY_SETTINGS_KEY,
  recordNovelDraftHistoryVersion,
  restoreNovelDraftHistoryVersion,
  saveNovelDraftHistorySettings,
} from "../novelDraftHistory";
import type { NovelDraftHistoryTrigger } from "../../lib/novelDraftHistory";
import type { DraftHistoryOriginProof } from "../novelDraftHistory";
import { openVerifiedHistorySource, saveVerifiedHistoryDraft } from "./novelHistorySourceFixture";

const PROJECT = "p-1";
const CHAPTER = "c-1";
const NOW = new Date("2026-12-23T01:30:00+08:00").getTime();
let seq = 0;
let source: DraftHistoryOriginProof | undefined;

async function record(
  content: string,
  trigger: NovelDraftHistoryTrigger = "auto",
  extra: Record<string, unknown> = {},
) {
  seq += 1;
  const savedAt = typeof extra.savedAt === "number" ? extra.savedAt : NOW + seq * 1000;
  if (source) source = await saveVerifiedHistoryDraft(source, PROJECT, CHAPTER, "第一章", content, savedAt);
  return recordNovelDraftHistoryVersion({
    projectId: PROJECT,
    chapterId: CHAPTER,
    title: "第一章",
    content,
    trigger,
    savedAt: NOW + seq * 1000,
    now: NOW + seq * 1000,
    ...extra,
    ...(source ? {source} : {}),
  });
}

beforeEach(async () => {
  await closeDatabase();
  await openDatabase();
  seq = 0;
  source = undefined;
});

describe("设置读写", () => {
  it("无 kv 时返回默认；保存后规范化并可读回", async () => {
    expect(await getNovelDraftHistorySettings()).toEqual({
      autoIntervalMin: 3,
      maxVersions: 20,
    });
    const saved = await saveNovelDraftHistorySettings({
      autoIntervalMin: 10,
      maxVersions: 50,
    });
    expect(saved).toEqual({ autoIntervalMin: 10, maxVersions: 50 });
    expect(await getSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY)).toContain('"autoIntervalMin":10');
    expect(await getNovelDraftHistorySettings()).toEqual({
      autoIntervalMin: 10,
      maxVersions: 50,
    });
  });

  it("损坏 JSON 回落默认", async () => {
    await setSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY, "{broken");
    expect(await getNovelDraftHistorySettings()).toEqual({
      autoIntervalMin: 3,
      maxVersions: 20,
    });
  });
});

describe("recordNovelDraftHistoryVersion", () => {
  it("首次写入并按章节持久化；再次读取一致", async () => {
    const result = await record("正文一", "manual");
    expect(result.added).toBe(true);
    if (!result.added) throw new Error("expected added");
    expect(result.version.trigger).toBe("manual");
    expect(result.version.projectId).toBe(PROJECT);
    expect(result.version.chapterId).toBe(CHAPTER);

    const map = await getNovelDraftHistoryMap();
    expect(map[PROJECT][CHAPTER]).toHaveLength(1);
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toContain("正文一");
    expect(await getChapterDraftHistory(PROJECT, CHAPTER)).toHaveLength(1);
  });

  it("与最近版本相同内容不重复写盘", async () => {
    await record("相同正文");
    const before = await getSetting(NOVEL_DRAFT_HISTORY_KEY);
    const duplicate = await record("相同正文");
    expect(duplicate.added).toBe(false);
    if (duplicate.added) throw new Error("expected duplicate");
    expect(duplicate.reason).toBe("duplicate");
    expect(await getSetting(NOVEL_DRAFT_HISTORY_KEY)).toBe(before);
  });

  it("按设置上限裁剪已核实同源最旧版本（合法上限 10）", async () => {
    source = await openVerifiedHistorySource(PROJECT, CHAPTER);
    await saveNovelDraftHistorySettings({ autoIntervalMin: 3, maxVersions: 10 });
    for (let i = 1; i <= 12; i += 1) {
      // 每次内容不同，避免去重
      // eslint-disable-next-line no-await-in-loop
      const r = await record(`正文${i}`);
      expect(r.added).toBe(true);
    }
    const versions = await getChapterDraftHistory(PROJECT, CHAPTER);
    expect(versions).toHaveLength(10);
    expect(versions.map((v) => v.content)).toEqual(
      Array.from({ length: 10 }, (_, i) => `正文${12 - i}`),
    );
  });
});

describe("markNovelDraftHistorySent", () => {
  it("标记最近发送版本并持久化；无历史返回 null", async () => {
    expect(await markNovelDraftHistorySent(PROJECT, CHAPTER)).toBeNull();

    await record("自动稿", "auto");
    const sent = await record("发送稿", "before_send", { sentTag: true });
    if (!sent.added) throw new Error("expected added");

    const marked = await markNovelDraftHistorySent(PROJECT, CHAPTER, sent.version.savedAt);
    expect(marked?.sentTag).toBe(true);

    const versions = await getChapterDraftHistory(PROJECT, CHAPTER);
    expect(versions.find((v) => v.id === sent.version.id)?.sentTag).toBe(true);
  });
});

describe("restoreNovelDraftHistoryVersion", () => {
  it("校验失败不写盘", async () => {
    const result = await restoreNovelDraftHistoryVersion({
      projectId: PROJECT,
      chapterId: CHAPTER,
      targetId: "missing",
      currentTitle: "第一章",
      currentContent: "当前",
    });
    expect(result.ok).toBe(false);
    expect(result.target).toBeNull();
    expect(await getChapterDraftHistory(PROJECT, CHAPTER)).toHaveLength(0);
  });

  it("恢复前把当前稿备份为 before_restore，并返回目标版本；原版本保留", async () => {
    const old = await record("旧版本内容", "manual");
    if (!old.added) throw new Error("expected old");
    // 当前稿与旧版本不同，模拟恢复前编辑器内容
    const currentContent = "恢复前的当前草稿";

    const result = await restoreNovelDraftHistoryVersion({
      projectId: PROJECT,
      chapterId: CHAPTER,
      targetId: old.version.id,
      currentTitle: "第一章",
      currentContent,
      currentSavedAt: NOW + 100_000,
      now: NOW + 100_000,
    });

    expect(result.ok).toBe(true);
    expect(result.target?.id).toBe(old.version.id);
    expect(result.backup?.trigger).toBe("before_restore");
    expect(result.backup?.content).toBe(currentContent);

    const versions = await getChapterDraftHistory(PROJECT, CHAPTER);
    expect(versions).toHaveLength(2);
    expect(versions[0].trigger).toBe("before_restore");
    expect(versions[1].id).toBe(old.version.id);
  });

  it("已核实同源当前稿与最近一版相同时不产生重复备份，但仍返回目标", async () => {
    source = await openVerifiedHistorySource(PROJECT, CHAPTER);
    const latest = await record("最近内容", "auto", { savedAt: NOW + 2000 });
    if (!latest.added) throw new Error("expected latest");
    const older = await record("更早内容", "manual", { savedAt: NOW + 1000 });
    if (!older.added) throw new Error("expected older");

    source = await saveVerifiedHistoryDraft(source, PROJECT, CHAPTER, "第一章", "最近内容", NOW + 3000);
    const result = await restoreNovelDraftHistoryVersion({
      projectId: PROJECT,
      chapterId: CHAPTER,
      targetId: older.version.id,
      source,
      currentTitle: "第一章",
      currentContent: "最近内容", // 与最新历史相同
      now: NOW,
    });

    expect(result.ok).toBe(true);
    expect(result.backup).toBeNull();
    expect(result.target?.id).toBe(older.version.id);
    const versions = await getChapterDraftHistory(PROJECT, CHAPTER);
    expect(versions).toHaveLength(2);
  });
});
