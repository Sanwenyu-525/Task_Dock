/* @vitest-environment jsdom */
// Admission for the new user-facing R19 entry: actual Shelf, recovery UI and
// production SQLite/API. Only RN and the OS clipboard/remote boundary are stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { NovelsScreen } from "../NovelsScreen";
import * as novels from "../../db/novels";
import * as annotation from "../../db/novelAnnotationSync";
import { captureNovelProgressPermit, saveLocalNovelProgress } from "../../db/novelProgress";
import * as positions from "../../db/novelProgressArchive";
import { novelDraftDestination } from "../../lib/sync/novelDraftDestination";
import { closeDatabase, getDatabase, openDatabase } from "../../db/database";
import { getSetting, setSetting } from "../../db/kv";
import { clearConnection, connectionSignal, loadConnection, saveConnection } from "../../db/syncConnection";
import { applyPullChanges, queueNovelDraftSync } from "../../db/sync";
import { NOVEL_DRAFT_HISTORY_KEY, recordNovelDraftHistoryVersion } from "../../db/novelDraftHistory";

const fixture = vi.hoisted(() => ({
  clipboard: vi.fn(async (_text: string) => undefined),
  share: vi.fn(), file: vi.fn(), network: vi.fn(async () => { throw new Error("No network in recovery test"); }),
}));
vi.mock("../../features/tools/shared/nativeTools", () => ({
  writeClipboard: fixture.clipboard, shareOutText: fixture.share, shareOutFile: fixture.share,
  writeToolTextFile: fixture.file,
}));
vi.mock("../../db/novels", async importOriginal => {
  const real = await importOriginal<typeof import("../../db/novels")>();
  return { ...real,
    listNovelProjects: vi.fn(real.listNovelProjects),
    listLocalNovelDraftRecovery: vi.fn(real.listLocalNovelDraftRecovery),
    readLocalNovelDraftRecovery: vi.fn(real.readLocalNovelDraftRecovery),
    prepareLocalNovelDraftRecoveryExport: vi.fn(real.prepareLocalNovelDraftRecoveryExport),
  };
});
vi.mock("../../db/novelAnnotationSync", async importOriginal => {
  const real=await importOriginal<typeof import("../../db/novelAnnotationSync")>();
  return {...real,listLocalAnnotationArchive:vi.fn(real.listLocalAnnotationArchive),
    readLocalAnnotationArchivePage:vi.fn(real.readLocalAnnotationArchivePage),readLocalAnnotationArchiveEntry:vi.fn(real.readLocalAnnotationArchiveEntry)};
});
vi.mock("../../db/novelProgressArchive", async importOriginal => {
  const real = await importOriginal<typeof import("../../db/novelProgressArchive")>();
  return { ...real, listLocalPositionArchive: vi.fn(real.listLocalPositionArchive), readLocalPositionArchive: vi.fn(real.readLocalPositionArchive) };
});
// Host adapter for the common RN Animated segmented control; preserve distinct selections.
vi.mock("../../components/SegmentedControl",async()=>{
  const React=await import("react");
  return {SegmentedControl:(props:{options:{value:string;label:string}[];value:string;onChange:(value:string)=>void})=>React.createElement("div",{role:"radiogroup"},
    props.options.map(option=>React.createElement("button",{key:option.value,"aria-label":"恢复分类："+option.label,"aria-pressed":props.value===option.value,onClick:()=>props.onChange(option.value)},option.label)))};
});
vi.mock("react-native", async () => {
  const React = await import("react");
  const host = (tag: string) => (props: Record<string, unknown>) => React.createElement(tag, {
    "aria-label": props.accessibilityLabel as string | undefined, role: props.accessibilityRole as string | undefined,
  }, props.children as React.ReactNode);
  return {
    View: host("div"), Text: host("span"), ScrollView: host("div"),
    Pressable: (props: Record<string, unknown>) => React.createElement("button", {
      "aria-label": props.accessibilityLabel as string | undefined,
      disabled: props.disabled as boolean | undefined, onClick: props.onPress as () => void,
    }, props.children as React.ReactNode),
    ActivityIndicator: () => React.createElement("div", { role: "progressbar" }),
    StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  };
});
vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  // Keep the closing subtree mounted, as the real animated modal does, so a
  // false visible flag alone cannot hide stale manuscript from this test.
  return { BottomSheet: (props: Record<string, unknown>) => {
    const everOpen = React.useRef(false);
    if (props.visible) everOpen.current = true;
    return everOpen.current ? React.createElement("div", {
      role: "dialog", "aria-label": props.accessibilityLabel as string, "aria-hidden": !props.visible,
    }, props.children as React.ReactNode) : null;
  } };
});
vi.mock("../../components/BackButton", () => ({ BackButton: () => null }));
vi.mock("../../components/NovelChapterList", () => ({ NovelChapterList: () => null }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../components/Chip", () => ({ Chip: () => null }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ scheme: "light", tokens: new Proxy({}, { get: () => "#000" }) }) }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("../../lib/novelOffline", () => ({ readNovelNetworkState: () => ({ type: "none" }), isNovelShelfOffline: () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = 1766000000000, P = "recover-project", OLD = "retired-chapter", NEW = "merged-chapter";
const BODY = "A 最新本机私稿";
const RAW_BODY = "  本机原始正文\r\n  下一段  ";
const A = { baseUrl: "https://192.0.2.1:47822", host: "192.0.2.1", port: 47822,
  serverName: "A", deviceId: "dev-a", platform: "android", instanceId: "instance-a",
  fingerprint: "01234567", tlsFingerprint: "a".repeat(64), pairedAt: "2026-12-25T00:00:00Z" };
const B = { ...A, serverName: "B", deviceId: "dev-b", instanceId: "instance-b", tlsFingerprint: "b".repeat(64) };
const real = () => vi.importActual<typeof import("../../db/novels")>("../../db/novels");

async function pair(meta: typeof A) {
  await saveConnection({ token: "c".repeat(64), meta });
  await applyPullChanges([
    { entity: "novel_project", id: P, rev: 1, deleted: false, updated_at: NOW,
      fields: { name: meta.serverName + " mirror", status: "active", createdAt: NOW, updatedAt: NOW } },
    ...[OLD, NEW].map((id, index) => ({ entity: "novel_chapter" as const, id, rev: 2 + index,
      deleted: false, updated_at: NOW, fields: { projectId: P, volumeId: null, title: meta.serverName + " " + id,
        sortOrder: index, content: meta.serverName + " mirror content", wordCount: 20, createdAt: NOW, updatedAt: NOW } })),
  ]);
}
async function seedDraft() {
  await novels.saveNovelEditDraft(P, OLD, { title: "私稿标题", content: BODY, savedAt: NOW + 10, baseUpdatedAt: NOW });
}
async function seedRetiredDraft() {
  await pair(A);
  const earlier = { projectId: P, chapterId: OLD, title: "旧待发", content: "旧待发内容",
    draftSavedAt: NOW + 2, baseUpdatedAt: NOW, baseContent: "A mirror content", sentAt: NOW + 3 };
  await novels.saveNovelEditDraft(P, OLD, { title: earlier.title, content: earlier.content,
    savedAt: earlier.draftSavedAt, baseUpdatedAt: NOW, baseContent: earlier.baseContent });
  await queueNovelDraftSync(earlier, { connection: (await loadConnection())!, signal: connectionSignal(),
    mode: "auto", freshSource: true, previousSentAt: null, previousRecord: null });
  expect((await recordNovelDraftHistoryVersion({ projectId: P, chapterId: OLD, title: "历史稿",
    content: "历史稿内容", now: NOW, savedAt: NOW + 1, trigger: "manual" })).added).toBe(true);
  await seedDraft();
  expect((await applyPullChanges([
    { entity: "novel_chapter", id: OLD, rev: 10, deleted: true, updated_at: NOW + 20, fields: {} },
  ])).deleted).toBe(1);
  expect((await novels.listNovelChapters(P)).map(item => item.id)).toEqual([NEW]);
}
async function snapshot() {
  const db = getDatabase();
  return {
    raw: await getSetting(novels.NOVEL_EDIT_DRAFTS_KEY), history: await getSetting(NOVEL_DRAFT_HISTORY_KEY),
    sent: await getSetting(novels.NOVEL_DRAFT_OUTBOX_KEY),
    outbox: await db.getAllAsync("SELECT * FROM outbox ORDER BY rowid"),
    conflicts: await db.getAllAsync("SELECT * FROM sync_conflicts ORDER BY rowid"),
    notes: await db.getAllAsync("SELECT * FROM notes ORDER BY rowid"),
    chapters: await db.getAllAsync("SELECT * FROM novel_chapters ORDER BY id"),
  };
}
function gate() {
  let entered!: () => void, release!: () => void;
  return { mark: new Promise<void>(resolve => { entered = resolve; }), wait: new Promise<void>(resolve => { release = resolve; }),
    entered: () => entered(), release: () => release() };
}

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLDivElement | null = null;
const nav = { push: vi.fn(), back: vi.fn() };
const list = vi.mocked(novels.listLocalNovelDraftRecovery);
const read = vi.mocked(novels.readLocalNovelDraftRecovery);
const prepare = vi.mocked(novels.prepareLocalNovelDraftRecoveryExport);
const selectLabel = "查看本机草稿：" + P + " / " + OLD;
const copyText = "复制本机草稿正文";
const copyJson = "复制完整本机草稿 JSON";
const sheetLabel = "本机草稿恢复";

async function flush() { await act(async () => { await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function until(predicate: () => boolean) {
  for (let i = 0; i < 30; i++) { if (predicate()) return; await flush(); }
  throw new Error("Expected actual recovery UI condition not reached");
}
function btn(label: string) {
  return [...(host?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(el => el.getAttribute("aria-label") === label);
}
function dialog() { return host?.querySelector<HTMLElement>('[role="dialog"][aria-label="' + sheetLabel + '"]'); }
async function press(label: string) {
  await until(() => !!btn(label));
  expect(btn(label)?.disabled).toBe(false);
  await act(async () => { btn(label)!.click(); });
  await flush();
}
async function mountShelf() {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root!.render(React.createElement(NovelsScreen, { nav: nav as never })); });
  await flush();
}
async function openList() {
  await press("本机草稿");
  await until(() => dialog()?.textContent?.includes("条可读记录") === true);
}
async function openDetail(label = selectLabel) {
  await press(label);
  await until(() => !!btn(copyJson));
}
async function expectNoExternalChanges(before: Awaited<ReturnType<typeof snapshot>>) {
  expect(await snapshot()).toEqual(before);
  expect(fixture.share).not.toHaveBeenCalled();
  expect(fixture.file).not.toHaveBeenCalled();
  expect(fixture.network).not.toHaveBeenCalled();
  expect(nav.push).not.toHaveBeenCalled();
}

beforeEach(async () => {
  if (process.env.TASK_DOCK_TEST_DB_FILE?.trim()) throw new Error("Unexpected non-isolated database path");
  await closeDatabase(); await openDatabase(); await clearConnection();
  vi.stubGlobal("fetch", fixture.network);
  fixture.clipboard.mockReset(); fixture.clipboard.mockResolvedValue(undefined);
  fixture.share.mockClear(); fixture.file.mockClear(); fixture.network.mockClear(); nav.push.mockClear();
  list.mockClear(); read.mockClear(); prepare.mockClear();
  vi.mocked(annotation.listLocalAnnotationArchive).mockClear();
  vi.mocked(annotation.readLocalAnnotationArchivePage).mockClear();
  vi.mocked(annotation.readLocalAnnotationArchiveEntry).mockClear();
  vi.mocked(positions.listLocalPositionArchive).mockClear();
  vi.mocked(positions.readLocalPositionArchive).mockClear();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove(); root = null; host = null;
  vi.unstubAllGlobals();
  await closeDatabase();
});

describe("R19 本机草稿恢复用户入口", () => {
  it("来源未知的长稿可逐页只读看完，不拆代理对和换行；复制仍重新核对整份快照", async () => {
    // Splits would land inside a surrogate pair and CRLF at 3200 / 6400 respectively.
    const body = "首".repeat(3199) + "🪶" + "中".repeat(3198) + "\r\n" + "尾".repeat(6600) + "  完\n";
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY, JSON.stringify({ [P]: { [OLD]: { title: "长稿", content: body } } }));
    const before = await snapshot();
    await mountShelf(); await openList(); await openDetail();
    const token = read.mock.calls[0]![0].versionToken;
    const shown = () => dialog()?.querySelector('[aria-label="本机草稿正文预览"]')?.textContent;
    expect(dialog()?.textContent).toContain("历史来源未知");
    expect(dialog()?.textContent).toContain("保存时间未知");
    expect(dialog()?.textContent).toContain(token.slice(0, 16));
    expect(btn("草稿正文上一页")?.disabled).toBe(true);
    const pages = [shown()];
    expect(pages[0]).toBe("首".repeat(3199));
    await press("草稿正文下一页"); const second = shown();
    expect(second).toBe("🪶" + "中".repeat(3198));
    await press("草稿正文上一页"); expect(shown()).toBe(pages[0]);
    await press("草稿正文下一页"); expect(shown()).toBe(second); pages.push(second);
    await press("草稿正文下一页"); expect(shown()?.startsWith("\r\n")).toBe(true); pages.push(shown());
    await press("草稿正文下一页"); pages.push(shown());
    await press("草稿正文下一页"); pages.push(shown());
    expect(btn("草稿正文下一页")?.disabled).toBe(true);
    expect(pages.join("")).toBe(body);
    expect(read).toHaveBeenCalledTimes(1); expect(prepare).not.toHaveBeenCalled();
    await press(copyText); expect(fixture.clipboard).toHaveBeenLastCalledWith(body);
    await press(copyJson); expect(JSON.parse(fixture.clipboard.mock.calls[1]![0])).toMatchObject({
      projectId: P, chapterId: OLD, provenance: "local-unknown", versionToken: token, draft: { content: body },
    });
    await press("返回本机草稿列表"); await openDetail();
    expect(shown()).toBe(pages[0]); expect(btn("草稿正文上一页")?.disabled).toBe(true);
    await expectNoExternalChanges(before);
  });

  it("无作品/未配对也能打开；只读列表不含原文，明确选择后完整复制原换行与精确JSON", async () => {
    // Legacy raw JSON must not be normalized, including unknown integer precision.
    const raw = '{"' + P + '":{"' + OLD + '":{"title":"旧稿","content":' + JSON.stringify(RAW_BODY) +
      ',"savedAt":0,"future":9007199254740993},"bad":{"title":"坏记录"}}}';
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY, raw);
    expect(await novels.listNovelProjects()).toEqual([]);
    const before = await snapshot();
    await mountShelf();
    await until(() => host?.textContent?.includes("还没有收到小说") === true);
    expect(list).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled();
    await openList();
    expect(dialog()?.textContent).toContain("旧稿");
    expect(dialog()?.textContent).toContain("历史来源未知");
    expect(dialog()?.textContent).toContain("保存时间未知");
    expect(dialog()?.textContent).toContain("1 条记录无法读取");
    expect(dialog()?.textContent).not.toContain(RAW_BODY);
    expect(read).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled();
    expect(fixture.clipboard).not.toHaveBeenCalled();
    await openDetail();
    expect(dialog()?.querySelector('[aria-label="本机草稿正文预览"]')?.textContent).toBe(RAW_BODY);
    expect(read).toHaveBeenCalledTimes(1);
    await press(copyText);
    expect(fixture.clipboard).toHaveBeenLastCalledWith(RAW_BODY);
    await press(copyJson);
    const copied = fixture.clipboard.mock.calls[1]![0];
    expect(copied).toContain('"future":9007199254740993');
    expect(JSON.parse(copied)).toMatchObject({ format: "taskdock.local-novel-draft.v1", projectId: P,
      chapterId: OLD, provenance: "local-unknown", draft: { content: RAW_BODY } });
    expect(prepare.mock.calls.map(call => call[1])).toEqual(["text", "json"]);
    await press("关闭本机草稿");
    // Our modal stub intentionally retains closing children.
    expect(dialog()?.textContent).not.toContain(RAW_BODY);
    expect(btn(copyJson)).toBeUndefined();
    await expectNoExternalChanges(before);
  });

  it("真实墓碑旧章仍可取回最新私稿，不把新章、旧待发或历史冒充原稿", async () => {
    await seedRetiredDraft();
    const before = await snapshot();
    await mountShelf();
    await openList();
    expect(dialog()?.textContent).toContain("当前目录不可见");
    expect(dialog()?.textContent).not.toContain(NEW);
    expect(dialog()?.textContent).not.toContain(BODY);
    await openDetail();
    expect(dialog()?.textContent).toContain(BODY);
    expect(dialog()?.textContent).not.toContain("旧待发内容");
    expect(dialog()?.textContent).not.toContain("历史稿内容");
    await press(copyText);
    expect(fixture.clipboard).toHaveBeenCalledWith(BODY);
    await expectNoExternalChanges(before);
  });

  it("书架尚在加载或镜像读取失败时入口仍独立可用", async () => {
    await seedDraft();
    const original = await real();
    const pending = gate();
    vi.mocked(novels.listNovelProjects).mockImplementationOnce(async () => {
      const result = await original.listNovelProjects(); pending.entered(); await pending.wait;
      throw new Error("isolated mirror read failure " + result.length);
    });
    await mountShelf(); await pending.mark;
    try {
      await openList();
      expect(dialog()?.textContent).toContain("私稿标题");
      await openDetail(); expect(dialog()?.textContent).toContain(BODY);
    } finally { await act(async () => pending.release()); await flush(); }
    await until(() => host?.textContent?.includes("读取小说失败") === true);
    expect(btn("本机草稿")).toBeDefined();
    expect(dialog()?.textContent).toContain(BODY);
  });

  it("同 savedAt 更新使旧详情复制被拒，重新列出后须用户重新选择", async () => {
    await seedDraft(); await mountShelf(); await openList(); await openDetail();
    await novels.saveNovelEditDraft(P, OLD, { title: "后来稿", content: "精确新版本", savedAt: NOW + 10, baseUpdatedAt: NOW });
    const before = await snapshot();
    await press(copyJson);
    expect(dialog()?.textContent).toContain("所选草稿已有变化");
    expect(dialog()?.textContent).not.toContain(BODY);
    expect(fixture.clipboard).not.toHaveBeenCalled();
    await press("重新读取本机草稿");
    await until(() => !!btn(selectLabel));
    expect(dialog()?.textContent).toContain("后来稿");
    expect(dialog()?.textContent).not.toContain("精确新版本");
    await openDetail(); await press(copyText);
    expect(fixture.clipboard).toHaveBeenCalledWith("精确新版本");
    await expectNoExternalChanges(before);
  });

  it("配对A换成B同ID时，即使旧导出已返回但尚未调用系统桥，也不能复制旧稿或自动重新选择", async () => {
    await pair(A); await seedDraft(); await mountShelf(); await openList(); await openDetail();
    const original = await real(); const pending = gate();
    prepare.mockImplementationOnce(async (...args) => {
      const result = await original.prepareLocalNovelDraftRecoveryExport(...args);
      expect(result.status).toBe("ready"); pending.entered(); await pending.wait; return result;
    });
    await press(copyJson); await pending.mark;
    const source = connectionSignal();
    try {
      await act(async () => { await pair(B); });
      expect(source.aborted).toBe(true);
      expect(dialog()?.textContent).toContain("配对已变化");
      expect(dialog()?.textContent).not.toContain(BODY);
    } finally { await act(async () => pending.release()); await flush(); }
    expect(fixture.clipboard).not.toHaveBeenCalled(); expect(btn(copyJson)).toBeUndefined();
    const before = await snapshot();
    await press("重新读取本机草稿"); await until(() => !!btn(selectLabel));
    expect(dialog()?.textContent).toContain("仅目录 ID 相符，并非来源证明");
    expect(dialog()?.textContent).not.toContain(BODY);
    await openDetail(); await press(copyText);
    expect(fixture.clipboard).toHaveBeenCalledWith(BODY);
    await expectNoExternalChanges(before);
  });

  it("关闭再打开同一弹层时旧详情迟响应不得显示原文或触发复制", async () => {
    await seedDraft(); const before = await snapshot();
    await mountShelf(); await openList();
    const original = await real(); const pending = gate();
    read.mockImplementationOnce(async (...args) => {
      const result = await original.readLocalNovelDraftRecovery(...args);
      expect(result.status).toBe("ready"); pending.entered(); await pending.wait; return result;
    });
    await press(selectLabel); await pending.mark;
    try {
      await press("关闭本机草稿");
      await openList();
    } finally { await act(async () => pending.release()); await flush(); }
    expect(dialog()?.textContent).not.toContain(BODY);
    expect(btn(copyJson)).toBeUndefined(); expect(fixture.clipboard).not.toHaveBeenCalled();
    await openDetail(); await press(copyJson);
    expect(fixture.clipboard).toHaveBeenCalledTimes(1);
    await expectNoExternalChanges(before);
  });

  it("快速双击同一次只核验一次，系统拒绝时不报复制成功且显式重试重新核验", async () => {
    await seedDraft(); const before = await snapshot(); await mountShelf(); await openList(); await openDetail();
    const original = await real(); const pending = gate();
    prepare.mockImplementationOnce(async (...args) => {
      const result = await original.prepareLocalNovelDraftRecoveryExport(...args);
      pending.entered(); await pending.wait; return result;
    });
    fixture.clipboard.mockRejectedValueOnce(new Error("OS denied"));
    const button = btn(copyText)!;
    await act(async () => { button.click(); button.click(); });
    await pending.mark;
    try {
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(btn(copyText)?.disabled).toBe(true);
    } finally { await act(async () => pending.release()); await flush(); }
    await until(() => dialog()?.textContent?.includes("复制失败") === true);
    expect(dialog()?.textContent).not.toContain("正文已复制");
    await press(copyText);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(fixture.clipboard).toHaveBeenCalledTimes(2);
    expect(dialog()?.textContent).toContain("正文已复制");
    await expectNoExternalChanges(before);
  });

  it.each([
    { raw: "{}", message: "所选本机草稿已不存在" },
    { raw: JSON.stringify({ [P]: { [OLD]: { title: "broken" } } }), message: "所选草稿无法精确读取" },
  ])("旧选择缺失/损坏拒复制：$message", async ({ raw, message }) => {
    await seedDraft(); await mountShelf(); await openList(); await openDetail();
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY, raw);
    const before = await snapshot(); await press(copyJson);
    expect(dialog()?.textContent).toContain(message);
    expect(dialog()?.textContent).not.toContain(BODY);
    expect(fixture.clipboard).not.toHaveBeenCalled();
    await expectNoExternalChanges(before);
  });

  it("损坏总记录不是没有草稿；真实空存储与空正文记录明确区分", async () => {
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY, "{broken-json");
    const before = await snapshot();
    await mountShelf(); await press("本机草稿");
    await until(() => dialog()?.textContent?.includes("读取失败") === true);
    expect(dialog()?.textContent).not.toContain("本机暂无草稿");
    await expectNoExternalChanges(before);
    await setSetting(novels.NOVEL_EDIT_DRAFTS_KEY, "{}"); await press("重新读取本机草稿");
    await until(() => dialog()?.textContent?.includes("本机暂无草稿") === true);
    await novels.saveNovelEditDraft(P, OLD, { title: "空正文", content: "", savedAt: NOW, baseUpdatedAt: 0 });
    await press("刷新本机草稿列表"); await until(() => !!btn(selectLabel)); await openDetail();
    expect(dialog()?.textContent).toContain("原始正文为空");
    expect(btn(copyText)?.disabled).toBe(true);
    const emptyState = await snapshot();
    await press(copyJson);
    expect(JSON.parse(fixture.clipboard.mock.calls[0]![0]).draft.content).toBe("");
    expect(fixture.clipboard).toHaveBeenCalledTimes(1);
    await expectNoExternalChanges(emptyState);
  });
});


describe("本机恢复弹层历史批注独立内部视图",()=>{
  const A_DEST=novelDraftDestination(A)!;
  const groupLabel="查看历史批注来源："+A_DEST+" / "+P;
  const historyTab="恢复分类：历史批注";
  const draftTab="恢复分类：本机草稿";
  const historyCopy="复制本机历史批注完整备份";
  const listArchive=vi.mocked(annotation.listLocalAnnotationArchive);
  const readPage=vi.mocked(annotation.readLocalAnnotationArchivePage);
  const readEntry=vi.mocked(annotation.readLocalAnnotationArchiveEntry);
  const realArchive=()=>vi.importActual<typeof import("../../db/novelAnnotationSync")>("../../db/novelAnnotationSync");
  async function seedArchive(count=1,changePair=false){
    await pair(A);
    const permit=(await captureNovelProgressPermit())!;
    const ids:string[]=[];
    for(let i=0;i<count;i++)ids.push(await annotation.saveScopedAnnotation(permit,{projectId:P,chapterId:OLD,paragraphIndex:0,excerpt:"旧来源摘录",note:"旧来源私密批注"+i,anchorHash:null,chapterHash:null,timestamp:NOW+i},null));
    const frozen=await annotation.buildAnnotationOps(A_DEST);
    if(changePair){
      await pair(B);
      await annotation.saveScopedAnnotation((await captureNovelProgressPermit())!,{projectId:P,chapterId:OLD,paragraphIndex:0,excerpt:"B 摘录",note:"B 当前活跃批注",anchorHash:null,chapterHash:null,timestamp:NOW+500},null);
    }else await applyPullChanges([{entity:"novel_project",id:P,rev:10,deleted:true,updated_at:NOW+100,fields:{}}]);
    return {ids,frozen};
  }
  async function annotationsSnapshot(){
    const db=getDatabase();
    return {rows:await db.getAllAsync("SELECT * FROM novel_annotations ORDER BY destination,id"),
      history:await db.getAllAsync("SELECT * FROM novel_annotation_resolutions ORDER BY resolution_id"),other:await snapshot()};
  }
  async function openHistory(){
    await openList();
    expect(listArchive).not.toHaveBeenCalled();
    expect(readEntry).not.toHaveBeenCalled();
    await press(historyTab);await until(()=>!!btn(groupLabel));
    expect(host?.querySelectorAll('[role="dialog"]').length).toBe(1);
  }
  const rowLabel=(id:string)=>"查看历史批注：retired:"+id;
  async function openHistoricalDetail(id:string){
    await press(groupLabel);await until(()=>!!btn(rowLabel(id)));
    await press(rowLabel(id));await until(()=>!!btn(historyCopy));
  }

  it("默认草稿不读历史；A→B同ID只列旧源meta、分页可达且显式复制原冻结信封，无网络/写入",async()=>{
    const {ids,frozen}=await seedArchive(21,true);
    const before=await annotationsSnapshot();
    await mountShelf();await openHistory();
    expect(dialog()?.textContent).toContain("历史来源 · 未关联当前目录");
    expect(dialog()?.textContent).not.toContain("旧来源私密批注");
    expect(dialog()?.textContent).not.toContain("B 当前活跃批注");
    expect(readPage).not.toHaveBeenCalled();expect(readEntry).not.toHaveBeenCalled();
    await press(groupLabel);await until(()=>!!btn(rowLabel(ids[20])));
    expect(readEntry).not.toHaveBeenCalled();
    expect(dialog()?.textContent).not.toContain("旧来源摘录");
    expect(btn(rowLabel(ids[0]))).toBeUndefined();
    await press("历史批注下一页");await until(()=>!!btn(rowLabel(ids[0])));
    expect(dialog()?.textContent).toContain("第 2 页");
    expect(btn("历史批注下一页")?.disabled).toBe(true);
    await press(rowLabel(ids[0]));await until(()=>!!btn(historyCopy));
    expect(dialog()?.textContent).toContain("旧来源私密批注0");
    expect(dialog()?.textContent).toContain(A_DEST);
    expect(dialog()?.textContent).not.toContain("B 当前活跃批注");
    await press(historyCopy);
    expect(readEntry).toHaveBeenCalledTimes(2);
    expect(fixture.clipboard).toHaveBeenCalledTimes(1);
    const copied=fixture.clipboard.mock.calls[0]![0];
    expect(copied).toContain("旧来源私密批注0");
    expect(copied).toContain(frozen.find(op=>op.id===ids[0])!.op_id);
    expect(copied).not.toContain("当前配对来源");
    await press(draftTab);
    expect(dialog()?.textContent).not.toContain("旧来源私密批注0");
    expect(btn(historyCopy)).toBeUndefined();
    await press("关闭本机草稿");
    expect(dialog()?.textContent).not.toContain("旧来源私密批注0");
    expect(await annotationsSnapshot()).toEqual(before);
    await expectNoExternalChanges(before.other);
  });

  it("整部作品删除后草稿入口可见，旧详情晚返回遇切tab/关闭不显示也不复制",async()=>{
    const {ids}=await seedArchive();const before=await annotationsSnapshot();
    await mountShelf();await openHistory();await press(groupLabel);await until(()=>!!btn(rowLabel(ids[0])));
    const real=await realArchive();const pending=gate();
    readEntry.mockImplementationOnce(async(...args)=>{const value=await real.readLocalAnnotationArchiveEntry(...args);expect(value.status).toBe("ready");pending.entered();await pending.wait;return value});
    await press(rowLabel(ids[0]));await pending.mark;
    try{await press(draftTab);await press("关闭本机草稿");await openHistoryAfterPrior();}finally{await act(async()=>pending.release());await flush()}
    expect(dialog()?.textContent).not.toContain("旧来源私密批注0");
    expect(btn(historyCopy)).toBeUndefined();expect(fixture.clipboard).not.toHaveBeenCalled();
    expect(await annotationsSnapshot()).toEqual(before);
    await expectNoExternalChanges(before.other);
  });

  async function openHistoryAfterPrior(){
    await openList();await press(historyTab);await until(()=>!!btn(groupLabel));
  }

  it("展示历史详情后版本变化，复制重新验证并拒绝旧内容；原始记录不改",async()=>{
    const {ids}=await seedArchive();await mountShelf();await openHistory();await openHistoricalDetail(ids[0]);
    expect(dialog()?.textContent).toContain("旧来源私密批注0");
    await getDatabase().runAsync("UPDATE novel_annotations SET local_json=json_set(local_json,'$.note','竞争新记录') WHERE destination=? AND id=?",[A_DEST,ids[0]]);
    const before=await annotationsSnapshot();await press(historyCopy);
    expect(dialog()?.textContent).toContain("历史记录已有变化");
    expect(dialog()?.textContent).not.toContain("旧来源私密批注0");
    expect(fixture.clipboard).not.toHaveBeenCalled();
    await press("重新读取本机历史批注");await until(()=>!!btn(groupLabel));
    await openHistoricalDetail(ids[0]);expect(dialog()?.textContent).toContain("竞争新记录");
    await press(historyCopy);expect(fixture.clipboard.mock.calls[0]![0]).toContain("竞争新记录");
    expect(await annotationsSnapshot()).toEqual(before);
    await expectNoExternalChanges(before.other);
  });

  it("配对变化中旧复制已核对但尚未交给系统剪贴板，拒绝旧结果且清空原文",async()=>{
    const {ids}=await seedArchive();await mountShelf();await openHistory();await openHistoricalDetail(ids[0]);
    const real=await realArchive();const pending=gate();
    readEntry.mockImplementationOnce(async(...args)=>{const value=await real.readLocalAnnotationArchiveEntry(...args);expect(value.status).toBe("ready");pending.entered();await pending.wait;return value});
    await press(historyCopy);await pending.mark;
    try{await act(async()=>{await pair(B)});expect(dialog()?.textContent).toContain("配对已变化");expect(dialog()?.textContent).not.toContain("旧来源私密批注0");}
    finally{await act(async()=>pending.release());await flush()}
    expect(fixture.clipboard).not.toHaveBeenCalled();expect(btn(historyCopy)).toBeUndefined();
    const before=await annotationsSnapshot();
    await press("重新读取本机历史批注");await until(()=>!!btn(groupLabel));
    expect(dialog()?.textContent).toContain("历史来源 · 未关联当前目录");
    expect(await annotationsSnapshot()).toEqual(before);
    await expectNoExternalChanges(before.other);
  });
});

describe("本机恢复阅读位置独立内部视图", () => {
  const POSITION_TAB = "恢复分类：阅读位置";
  const DRAFT_TAB = "恢复分类：本机草稿";
  const copyPosition = "复制本机历史位置完整备份";
  const aOrigin = novelDraftDestination(A)!;
  const bOrigin = novelDraftDestination(B)!;
  const listPosition = vi.mocked(positions.listLocalPositionArchive);
  const readPosition = vi.mocked(positions.readLocalPositionArchive);
  const input = (chapterTitle: string, updatedAt = NOW, percent = 36) => ({
    chapterId: OLD, chapterTitle, paragraphIndex: 8, mode: "read" as const, updatedAt, percent,
  });
  async function seedPositions(withB = true) {
    await saveLocalNovelProgress(P, input("来源未记录原位置", NOW, 11));
    await pair(A);
    await saveLocalNovelProgress(P, input("A 历史原位置", NOW + 1, 42), aOrigin);
    if (withB) {
      await pair(B);
      await saveLocalNovelProgress(P, input("B 当前原位置", NOW + 2, 61), bOrigin);
    }
  }
  const positionButton = (title: string) => [...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])]
    .find(button => button.getAttribute("aria-label")?.startsWith("查看历史位置：") && button.textContent?.includes(title));
  async function openPositions() {
    await openList();
    expect(listPosition).not.toHaveBeenCalled();
    await press(POSITION_TAB);
    await until(() => dialog()?.textContent?.includes("原始位置记录") === true);
  }
  async function choosePosition(title: string) {
    await until(() => !!positionButton(title));
    await press(positionButton(title)!.getAttribute("aria-label")!);
    await until(() => !!btn(copyPosition));
  }
  async function positionState() {
    return { original: await snapshot(), kv: await getDatabase().getAllAsync("SELECT * FROM kv ORDER BY key") };
  }

  it("A→B同ID区分来源；旧稿不被替换，活动提示不绑定历史坐标；复制完整原位置不导航不发送", async () => {
    await seedPositions();
    const before = await positionState();
    await mountShelf(); await openPositions();
    expect(dialog()?.textContent).toContain("A 历史原位置");
    expect(dialog()?.textContent).toContain("B 当前原位置");
    expect(dialog()?.textContent).toContain("历史来源未知");
    expect(positionButton("A 历史原位置")?.textContent).toContain("非当前已核实来源");
    expect(positionButton("B 当前原位置")?.textContent).toContain("同源当前章节可见");
    expect(host?.querySelectorAll('[role="dialog"]').length).toBe(1);
    expect(readPosition).not.toHaveBeenCalled();
    await choosePosition("A 历史原位置");
    expect(dialog()?.textContent).toContain("42%");
    expect(dialog()?.textContent).toContain("原始段落索引：8");
    expect(dialog()?.textContent).toContain("本机快照指纹：");
    expect(dialog()?.textContent).not.toContain("B 当前原位置");
    await press(copyPosition);
    expect(readPosition).toHaveBeenCalledTimes(2);
    const exported = JSON.parse(fixture.clipboard.mock.calls[0]![0]);
    expect(exported).toMatchObject({ slot: "held-local", destination: aOrigin, projectId: P,
      position: { chapterId: OLD, chapterTitle: "A 历史原位置", percent: 42, updatedAt: NOW + 1 } });
    await press("返回历史位置列表");
    await choosePosition("来源未记录原位置");
    await press(copyPosition);
    const unknown = JSON.parse(fixture.clipboard.mock.calls[1]![0]);
    expect(unknown.destination).toBeNull();
    expect(unknown.position.chapterTitle).toBe("来源未记录原位置");
    await press(DRAFT_TAB); expect(dialog()?.textContent).not.toContain("来源未记录原位置");
    expect(btn(copyPosition)).toBeUndefined();
    expect(await positionState()).toEqual(before);
    await expectNoExternalChanges(before.original);
  });

  it("实际位置更新时拒绝复制旧快照，返回重读可以复制新原始位置；长列表能到末页", async () => {
    await seedPositions(false);
    for (let i = 0; i < 23; i++) await saveLocalNovelProgress("zz-position-" + i.toString().padStart(2, "0"), input("末尾历史 " + i));
    await mountShelf(); await openPositions();
    await press("历史位置下一页");
    expect(positionButton("末尾历史 22")).toBeDefined();
    expect(btn("历史位置下一页")?.disabled).toBe(true);
    await press("历史位置上一页");
    await choosePosition("A 历史原位置");
    await saveLocalNovelProgress(P, input("A 新原始位置", NOW + 10, 66), aOrigin);
    const before = await positionState();
    await press(copyPosition);
    expect(dialog()?.textContent).toContain("所选位置已有变化");
    expect(dialog()?.textContent).not.toContain("A 历史原位置");
    expect(fixture.clipboard).not.toHaveBeenCalled();
    await press("重新读取本机历史位置"); await choosePosition("A 新原始位置"); await press(copyPosition);
    expect(JSON.parse(fixture.clipboard.mock.calls[0]![0]).position).toMatchObject({ chapterTitle: "A 新原始位置", percent: 66 });
    expect(await positionState()).toEqual(before);
  });

  it("配对变化清空旧查看，延迟复制核对回包不能在新配对上进入剪贴板", async () => {
    await seedPositions(false); await mountShelf(); await openPositions(); await choosePosition("A 历史原位置");
    const real = await vi.importActual<typeof import("../../db/novelProgressArchive")>("../../db/novelProgressArchive");
    const pending = gate();
    readPosition.mockImplementationOnce(async (...args) => {
      const result = await real.readLocalPositionArchive(...args);
      expect(result.status).toBe("ready"); pending.entered(); await pending.wait; return result;
    });
    await press(copyPosition); await pending.mark;
    try {
      await act(async () => { await pair(B); });
      expect(dialog()?.textContent).toContain("配对已变化");
      expect(dialog()?.textContent).not.toContain("A 历史原位置");
    } finally { await act(async () => pending.release()); await flush(); }
    expect(fixture.clipboard).not.toHaveBeenCalled();
    expect(btn(copyPosition)).toBeUndefined();
    await press("重新读取本机历史位置"); await choosePosition("A 历史原位置");
    expect(dialog()?.textContent).toContain("非当前已核实来源");
    expect(nav.push).not.toHaveBeenCalled();
  });
});

describe("历史版本内页复用现有本机恢复弹层",()=>{
  const tab="恢复分类：历史版本", rawCopy="复制完整历史原始 JSON", textCopy="复制完整历史正文";
  const rawBackup='{"id":"backup-v","title":"未核验扩展","content":"私有备份","extension":{"n":9007199254740993,"x":1,"x":2}}';
  const exact='{"id":"normal-v","title":"历史正文","content":"私有旧正文","savedAt":1}';
  const rows=(...items:string[])=>JSON.stringify(P)+":{"+JSON.stringify(OLD)+":["+items.join(",")+"]}";
  const lookup=(id:string)=>[...(dialog()?.querySelectorAll<HTMLButtonElement>("button")??[])]
    .find(button=>button.getAttribute("aria-label")?.startsWith("查看历史版本："+id+" / "));
  async function seedHistory(...items:string[]){
    await setSetting(NOVEL_DRAFT_HISTORY_KEY,"{"+rows(...items)+"}");
  }
  async function openHistory(){
    await openList();await press(tab);
    await until(()=>!!lookup("backup-v"));
  }
  async function openVersion(id:string){
    await until(()=>!!lookup(id));
    await press(lookup(id)!.getAttribute("aria-label")!);
    await until(()=>!!btn(rawCopy));
  }
  it("旧未知扩展的仅原始JSON备份与正常只读版本同页；不进入编辑/发送/新弹窗",async()=>{
    await seedHistory(rawBackup,exact);
    const before=await snapshot();
    await mountShelf();await openHistory();
    expect(lookup("backup-v")?.textContent).toContain("未核验原始备份");
    expect(lookup("normal-v")?.textContent).toContain("原始历史版本");
    expect(host?.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await openVersion("backup-v");
    expect(btn(textCopy)).toBeUndefined();
    expect(dialog()?.textContent).toContain("仅可完整导出原始 JSON");
    await press(rawCopy);
    await until(()=>fixture.clipboard.mock.calls.length===1);
    expect(fixture.clipboard.mock.calls[0]![0]).toContain('"history":'+rawBackup+"}");
    expect(JSON.parse(fixture.clipboard.mock.calls[0]![0])).toMatchObject({integrity:"raw-backup",source:{kind:"legacy-unknown"}});
    await press("返回历史版本列表");await openVersion("normal-v");
    await press(textCopy);
    await until(()=>fixture.clipboard.mock.calls.length===2);
    expect(fixture.clipboard.mock.calls[1]![0]).toBe("私有旧正文");
    await expectNoExternalChanges(before);
  });
  it("原始备份的未知大整数变化后旧选择不能复制；换源立即取消",async()=>{
    await seedHistory(rawBackup,exact);
    await mountShelf();await openHistory();await openVersion("backup-v");
    const changed=rawBackup.replace("9007199254740993","9007199254740992");
    await seedHistory(changed,exact);
    await press(rawCopy);
    await until(()=>dialog()?.textContent?.includes("已有变化")===true);
    expect(fixture.clipboard).not.toHaveBeenCalled();
    await press("重新读取历史版本");await openVersion("backup-v");
    await act(async()=>{await pair(B);});
    expect(btn(rawCopy)).toBeUndefined();
    expect(dialog()?.textContent).toContain("配对已变化");
    expect(fixture.clipboard).not.toHaveBeenCalled();
  });
});
