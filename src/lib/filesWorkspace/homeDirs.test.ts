//! homeDirs 内核单测：首页目录 / 目录分区 / 最近目录的单一数据源与唯一写入口。
//!
//! 覆盖：
//! 1. store 路径（已 hydrate）：同步改 store → 立即写完整快照、去重/上限口径、
//!    新增/取消/移除/记录最近/清空最近；写盘失败回滚内存并抛错；
//! 2. 设置快照路径（未 hydrate）：只改 `file_workspace_layouts`，不触碰未 hydrate 的 store；
//! 3. 静态单一实现守卫：store 不再暴露旧动作，生产代码无旧调用方，胶囊旧 hook 已删除，
//!    完整页关键消费方不再各自直读 `s.pinnedDirs / s.recentDirs`。

import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FILE_WORKSPACE_SETTING_KEY,
  bindSettingsStore,
  type FilesWorkspacePersisted,
  type HomeDirSection,
} from "./persist";
import {
  addPinnedDir,
  clearRecentDirs,
  createDirSection,
  deleteDirSection,
  moveDirSection,
  moveDirToSection,
  readHomeDirs,
  recordRecentDir,
  removeDirFromSection,
  removeHomeDir,
  renameDirSection,
  setDirSectionCollapsed,
  togglePinnedDir,
} from "../../services/filesWorkspace/homeDirs";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";

interface MemSettings {
  settings: Record<string, unknown>;
  update: (patch: Record<string, unknown>) => Promise<void>;
}

let mem: MemSettings;

function emptyPersisted(): FilesWorkspacePersisted {
  return { version: 1, states: {}, templates: [], recentTemplates: [] };
}

function persisted(): FilesWorkspacePersisted {
  return mem.settings[FILE_WORKSPACE_SETTING_KEY] as FilesWorkspacePersisted;
}

function hydrateStore(
  pinned: string[],
  recent: string[] = [],
  sections: HomeDirSection[] = [],
): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [],
      activePaneId: "pane-1",
      pinnedDirs: pinned,
      dirSections: sections,
      recentDirs: recent,
    },
    "global",
  );
}

beforeEach(() => {
  mem = {
    settings: { [FILE_WORKSPACE_SETTING_KEY]: emptyPersisted() },
    async update(patch) {
      Object.assign(mem.settings, patch);
    },
  };
  bindSettingsStore(() => mem);
  useFilesWorkspaceStore.setState({ hydrated: false, pinnedDirs: [], recentDirs: [], dirSections: [] });
  useSettingsStore.setState({ settings: null });
});

afterEach(() => {
  bindSettingsStore(() => useSettingsStore.getState());
  vi.restoreAllMocks();
});

describe("homeDirs 内核 · store 路径（已 hydrate）", () => {
  it("新增收藏：同步改 store 镜像、立即写完整快照；重复加入无额外写入", async () => {
    hydrateStore([]);
    const updateSpy = vi.spyOn(mem, "update");
    await expect(addPinnedDir("D:\\A\\")).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\A"]);
    expect(persisted().states.global?.pinnedDirs).toEqual(["D:\\A"]);
    expect(updateSpy).toHaveBeenCalledTimes(1);

    await expect(addPinnedDir("D:\\A")).resolves.toBe(false);
    expect(updateSpy).toHaveBeenCalledTimes(1);

    await addPinnedDir("D:\\B");
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\B", "D:\\A"]);
    expect(persisted().states.global?.pinnedDirs).toEqual(["D:\\B", "D:\\A"]);
  });

  it("togglePinnedDir：未收藏→加入，已收藏→移除；胶囊/完整页同一份镜像", async () => {
    hydrateStore([]);
    await togglePinnedDir("D:\\P1");
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\P1"]);
    await togglePinnedDir("D:\\p1\\");
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([]);
    expect(persisted().states.global?.pinnedDirs).toEqual([]);
  });

  it("最近目录：置顶去重有界；移除仅最近行、清空最近不影响收藏", async () => {
    hydrateStore(["D:\\Pinned"], []);
    await recordRecentDir("D:\\R1");
    await recordRecentDir("D:\\R2");
    await recordRecentDir("D:\\R1");
    expect(useFilesWorkspaceStore.getState().recentDirs).toEqual(["D:\\R1", "D:\\R2"]);

    await expect(removeHomeDir("D:\\R1")).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().recentDirs).toEqual(["D:\\R2"]);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\Pinned"]);

    // 收藏行移除：只取消收藏。
    await expect(removeHomeDir("D:\\Pinned")).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([]);
    expect(useFilesWorkspaceStore.getState().recentDirs).toEqual(["D:\\R2"]);

    // 不在列表里的路径：无变化返回 false。
    await expect(removeHomeDir("D:\\Nope")).resolves.toBe(false);

    await addPinnedDir("D:\\Keep");
    await clearRecentDirs();
    expect(useFilesWorkspaceStore.getState().recentDirs).toEqual([]);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\Keep"]);
  });

  it.each(["project:b", "global"])("旧保存失败不回滚重新载入的现场 %s", async (key) => {
    hydrateStore(["D:\\A"]);
    mem.update = async () => { throw new Error("disk full"); };
    const saving = addPinnedDir("D:\\Pending");
    const next = { pinned: ["D:\\B"], recent: ["D:\\R"], sections: [
      { id: "b", name: "B", collapsed: false, dirs: ["D:\\B"] },
    ] };
    useFilesWorkspaceStore.getState().hydrate({
      tree: { type: "pane", paneId: "pane-1" }, panes: [], activePaneId: "pane-1",
      pinnedDirs: next.pinned, dirSections: next.sections, recentDirs: next.recent,
    }, key);
    await expect(saving).rejects.toThrow("disk full");
    expect(readHomeDirs()).toEqual(next);
  });

  it("前一笔失败不覆盖后来成功保存的完整目录快照", async () => {
    hydrateStore(["D:\\A"]);
    vi.spyOn(mem, "update").mockRejectedValueOnce(new Error("busy"));
    const first = addPinnedDir("D:\\B");
    const second = removeHomeDir("D:\\A");
    await expect(first).rejects.toThrow("busy");
    await expect(second).resolves.toBe(true);
    expect(persisted().states.global.pinnedDirs).toEqual(["D:\\B"]);
    expect(readHomeDirs().pinned).toEqual(persisted().states.global.pinnedDirs);
  });

  it("连续两笔写入都失败时退回最后成功的目录快照", async () => {
    hydrateStore(["D:\\A"]);
    mem.update = async () => { throw new Error("busy"); };
    const results = await Promise.allSettled([addPinnedDir("D:\\B"), recordRecentDir("D:\\R")]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(readHomeDirs()).toEqual({ pinned: ["D:\\A"], recent: [], sections: [] });
  });

  it("上限：收藏 ≤ 12、最近 ≤ 8", async () => {
    hydrateStore([], []);
    for (let i = 0; i < 14; i += 1) await addPinnedDir(`D:\\P${i}`);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toHaveLength(12);
    expect(useFilesWorkspaceStore.getState().pinnedDirs[0]).toBe("D:\\P13");

    for (let i = 0; i < 10; i += 1) await recordRecentDir(`D:\\R${i}`);
    expect(useFilesWorkspaceStore.getState().recentDirs).toHaveLength(8);
    expect(useFilesWorkspaceStore.getState().recentDirs[0]).toBe("D:\\R9");
  });

  it("写盘失败：回滚内存镜像并向上抛错（不吞错）", async () => {
    hydrateStore(["D:\\Before"], []);
    mem.update = async () => {
      throw new Error("disk full");
    };
    await expect(addPinnedDir("D:\\Beyond")).rejects.toThrow("disk full");
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\Before"]);
    expect(useFilesWorkspaceStore.getState().recentDirs).toEqual([]);
  });
});

describe("homeDirs 内核 · 目录分区（store 路径）", () => {
  it("新建/移入/移出/重命名/排序/折叠/删除都同步 store 并立即落盘", async () => {
    hydrateStore(["D:\\A", "D:\\B", "D:\\C"]);
    const sectionA = await createDirSection(" 工作 ", "D:\\A");
    expect(sectionA).toMatchObject({ name: "工作", collapsed: false, dirs: ["D:\\A"] });
    expect(useFilesWorkspaceStore.getState().dirSections).toEqual([sectionA]);
    expect(persisted().states.global?.dirSections).toEqual([sectionA]);

    const sectionB = await createDirSection("资料");
    expect(sectionB).toMatchObject({ name: "资料", collapsed: false, dirs: [] });
    // 空名 / 重名保护。
    await expect(createDirSection("   ")).resolves.toBeNull();
    await expect(createDirSection(" 工作 ")).resolves.toBeNull();

    await expect(moveDirToSection("D:\\B", sectionA!.id)).resolves.toBe(true);
    await expect(moveDirToSection("D:\\C", sectionB!.id)).resolves.toBe(true);
    expect(
      useFilesWorkspaceStore
        .getState()
        .dirSections.map((s) => ({ name: s.name, dirs: s.dirs })),
    ).toEqual([
      { name: "工作", dirs: ["D:\\A", "D:\\B"] },
      { name: "资料", dirs: ["D:\\C"] },
    ]);
    // 同一目录移入另一个分区会先从原分区摘除，绝不重复归属。
    await expect(moveDirToSection("D:\\B", sectionB!.id)).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual(["D:\\A"]);
    expect(useFilesWorkspaceStore.getState().dirSections[1].dirs).toEqual(["D:\\C", "D:\\B"]);

    await expect(removeDirFromSection("D:\\B")).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().dirSections[1].dirs).toEqual(["D:\\C"]);

    await expect(renameDirSection(sectionA!.id, " 工作区 ")).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().dirSections[0].name).toBe("工作区");
    await expect(renameDirSection(sectionB!.id, "工作区")).resolves.toBe(false);

    await expect(moveDirSection(sectionB!.id, -1)).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().dirSections.map((s) => s.name)).toEqual([
      "资料",
      "工作区",
    ]);
    await expect(setDirSectionCollapsed(sectionA!.id, true)).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().dirSections[1].collapsed).toBe(true);

    // 删除分区：分区内目录回到未分区，但 pinnedDirs 保留。
    await expect(deleteDirSection(sectionA!.id)).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().dirSections.map((s) => s.name)).toEqual(["资料"]);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\A", "D:\\B", "D:\\C"]);
    expect(persisted().states.global?.dirSections?.map((s) => s.name)).toEqual(["资料"]);

    // 从首页移除目录时同时清掉分区归属。
    await removeHomeDir("D:\\C");
    expect(useFilesWorkspaceStore.getState().dirSections[0].dirs).toEqual([]);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\A", "D:\\B"]);
  });

  it("分区写盘失败：回滚 store 镜像并抛错", async () => {
    hydrateStore(["D:\\A"]);
    mem.update = async () => {
      throw new Error("disk full");
    };
    await expect(createDirSection("工作", "D:\\A")).rejects.toThrow("disk full");
    expect(useFilesWorkspaceStore.getState().dirSections).toEqual([]);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual(["D:\\A"]);
  });

  it("分区数量上限 8：超出返回 null，不新增写入", async () => {
    hydrateStore([]);
    for (let i = 0; i < 8; i += 1) {
      await expect(createDirSection(`分区${i}`)).resolves.toMatchObject({ name: `分区${i}` });
    }
    await expect(createDirSection("第九个")).resolves.toBeNull();
    expect(useFilesWorkspaceStore.getState().dirSections).toHaveLength(8);
    expect(persisted().states.global?.dirSections).toHaveLength(8);
  });
});

describe("homeDirs 内核 · 设置快照路径（未 hydrate）", () => {
  it("只改 file_workspace_layouts 的 global scope，不把未 hydrate 的 store 当真值", async () => {
    expect(useFilesWorkspaceStore.getState().hydrated).toBe(false);
    await expect(addPinnedDir("D:\\S1")).resolves.toBe(true);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([]);
    expect(persisted().states.global?.pinnedDirs).toEqual(["D:\\S1"]);
    expect(readHomeDirs()).toEqual({ pinned: ["D:\\S1"], sections: [], recent: [] });

    // 重复加入：无变化时不动快照。
    await expect(addPinnedDir("D:\\S1")).resolves.toBe(false);

    await recordRecentDir("D:\\SR1");
    await recordRecentDir("D:\\SR2");
    expect(readHomeDirs()).toEqual({
      pinned: ["D:\\S1"],
      sections: [],
      recent: ["D:\\SR2", "D:\\SR1"],
    });

    await togglePinnedDir("D:\\S1");
    expect(readHomeDirs()).toEqual({ pinned: [], sections: [], recent: ["D:\\SR2", "D:\\SR1"] });

    await removeHomeDir("D:\\SR1");
    expect(readHomeDirs()).toEqual({ pinned: [], sections: [], recent: ["D:\\SR2"] });

    await clearRecentDirs();
    expect(readHomeDirs()).toEqual({ pinned: [], sections: [], recent: [] });
  });

  it("分区只写 global scope，不触碰未 hydrate 的 store；重开可读回同一顺序/折叠状态", async () => {
    useFilesWorkspaceStore.setState({
      hydrated: false,
      pinnedDirs: [],
      recentDirs: [],
      dirSections: [],
    });
    await addPinnedDir("D:\\A");
    await addPinnedDir("D:\\B");
    const working = await createDirSection("工作", "D:\\A");
    expect(working).toMatchObject({ name: "工作", collapsed: false, dirs: ["D:\\A"] });
    const docs = await createDirSection("资料");
    await expect(createDirSection(" 工作 ")).resolves.toBeNull();

    await expect(moveDirToSection("D:\\B", docs!.id)).resolves.toBe(true);
    await expect(renameDirSection(docs!.id, "资料库")).resolves.toBe(true);
    await expect(setDirSectionCollapsed(docs!.id, true)).resolves.toBe(true);
    await expect(moveDirSection(docs!.id, -1)).resolves.toBe(true);

    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([]);
    expect(useFilesWorkspaceStore.getState().dirSections).toEqual([]);
    expect(persisted().states.global?.dirSections).toEqual([
      { id: docs!.id, name: "资料库", collapsed: true, dirs: ["D:\\B"] },
      { id: working!.id, name: "工作", collapsed: false, dirs: ["D:\\A"] },
    ]);
    expect(readHomeDirs()).toEqual({
      pinned: ["D:\\B", "D:\\A"],
      sections: [
        { id: docs!.id, name: "资料库", collapsed: true, dirs: ["D:\\B"] },
        { id: working!.id, name: "工作", collapsed: false, dirs: ["D:\\A"] },
      ],
      recent: [],
    });

    // 删除分区只移回未分区；pinnedDirs 保留，不动磁盘/最近。
    await expect(deleteDirSection(working!.id)).resolves.toBe(true);
    expect(readHomeDirs().pinned).toEqual(["D:\\B", "D:\\A"]);
    expect(readHomeDirs().sections.map((s) => s.name)).toEqual(["资料库"]);
  });

  it("设置尚未加载时写盘抛错并向上传递", async () => {
    mem.settings = { [FILE_WORKSPACE_SETTING_KEY]: emptyPersisted() };
    bindSettingsStore(() => ({ settings: null, update: mem.update }) as never);
    await expect(addPinnedDir("D:\\NoSettings")).rejects.toThrow("设置尚未加载");
  });
});

// ── 静态单一实现守卫 ──────────────────────────────────────────────

const SRC_ROOT = join(process.cwd(), "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const isTest = (p: string): boolean => /\.test\.tsx?$/.test(p);

describe("静态守卫 · 收藏/最近单一实现", () => {
  it("store 不再定义 recordRecentDir / clearRecentDirs / togglePinnedDir 动作", () => {
    const storeSrc = readFileSync(join(SRC_ROOT, "store", "useFilesWorkspaceStore.ts"), "utf8");
    expect(storeSrc).not.toMatch(/^\s*recordRecentDir:\s*\(/m);
    expect(storeSrc).not.toMatch(/^\s*clearRecentDirs:\s*\(/m);
    expect(storeSrc).not.toMatch(/^\s*togglePinnedDir:\s*\(/m);
  });

  it("生产代码无旧 store 动作调用方，且不再引用已删除的 FilesLite.useHomeDirs", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC_ROOT)) {
      if (isTest(file)) continue;
      const rel = file.slice(SRC_ROOT.length + 1).replace(/\\/g, "/");
      const src = readFileSync(file, "utf8");
      if (/getState\(\)\s*\.\s*(togglePinnedDir|recordRecentDir|clearRecentDirs)\b/.test(src)) {
        offenders.push(`${rel}: getState() 旧动作`);
      }
      if (/\b(?:s|store|state)\.(togglePinnedDir|recordRecentDir|clearRecentDirs)\(/.test(src)) {
        offenders.push(`${rel}: 旧 store 方法调用`);
      }
      if (/FilesLite\.useHomeDirs/.test(src)) offenders.push(`${rel}: 引用旧胶囊 hook`);
    }
    expect(offenders).toEqual([]);
    expect(existsSync(join(SRC_ROOT, "components", "capsule", "FilesLite.useHomeDirs.ts"))).toBe(false);
  });

  it("完整页关键消费方改读 homeDirs 内核，不再各自直读 s.pinnedDirs / s.recentDirs", () => {
    for (const rel of [
      "components/files/FilesWorkspacePanel.tsx",
      "components/files/FilePane.tsx",
      "components/files/FilePreviewPane.tsx",
    ]) {
      const src = readFileSync(join(SRC_ROOT, rel), "utf8");
      expect(src, rel).toMatch(/useHomeDirs\(\)/);
      expect(src, rel).not.toMatch(/\(\s*(s|state)\s*\)\s*=>\s*(s|state)\.(pinnedDirs|recentDirs)\b/);
    }
  });
});
