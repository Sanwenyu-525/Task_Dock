/**
 * @vitest-environment jsdom
 *
 * 能力开关回归：只读能力（胶囊）下不放行写入 / 删除 / 新建 / 粘贴 / 跨目录传输 / 剪切；
 * 全量能力（完整页）下菜单项与现网一致。
 */

import { describe, expect, it, vi } from "vitest";
import type { DropdownMenuItem } from "../../ui/DropdownMenu";
import type { FileMenuContext } from "../fileContextMenu";
import { buildFileContextMenu } from "../fileContextMenu";
import type { FolderTab } from "../../../store/useFilesWorkspaceStore";
import {
  BROWSE_ACTION_REQUIRES,
  CAPSULE_BROWSE,
  FULL_BROWSE,
  READ_ONLY_BROWSE,
  browseActionsFor,
  isBrowseActionAllowed,
  type BrowseActionId,
} from "./capabilities";

const t = (key: string) => key;

function stubTab(): FolderTab {
  return {
    tabId: "t1",
    openedPath: "D:\\lab",
    path: "D:\\lab",
    history: ["D:\\lab"],
    historyIndex: 0,
    viewMode: "list",
    sortField: "name",
    sortAsc: true,
    showHidden: false,
  } as unknown as FolderTab;
}

function stubContext(overrides: Partial<FileMenuContext> = {}): FileMenuContext {
  return {
    id: 1,
    x: 0,
    y: 0,
    source: { stateKey: "k", paneId: "p1", tabId: "t1", dir: "D:\\lab" },
    projectIdentity: "k",
    entry: {
      name: "a.txt",
      kind: "file",
      ext: "txt",
      size: 1,
      modifiedMs: 1,
      hidden: false,
      category: "text",
    },
    selection: ["D:\\lab\\a.txt"],
    targets: [],
    knownPaths: [],
    focusTarget: null,
    ...overrides,
  };
}

function stubActions() {
  return {
    open: vi.fn(),
    openWith: vi.fn(),
    preview: vi.fn(),
    clipboard: vi.fn(),
    exportSystem: vi.fn(),
    copyText: vi.fn(),
    transfer: vi.fn(),
    rename: vi.fn(),
    batchRename: vi.fn(),
    compare: vi.fn(),
    shelf: vi.fn(),
    terminal: vi.fn(),
    reveal: vi.fn(),
    details: vi.fn(),
    nativeProps: vi.fn(),
    delete: vi.fn(),
    paste: vi.fn(),
    cancelCut: vi.fn(),
    create: vi.fn(),
    refresh: vi.fn(),
    undoDelete: vi.fn(),
    patchTab: vi.fn(),
  };
}

function allKeys(items: readonly DropdownMenuItem[]): string[] {
  return items.flatMap((item) => [item.key, ...(item.children ? allKeys(item.children) : [])]);
}

function menu(caps: typeof FULL_BROWSE, context: FileMenuContext) {
  return buildFileContextMenu({
    context,
    tab: stubTab(),
    t,
    pasteEnabled: true,
    cutCount: 1,
    systemExportSupported: false,
    systemExportBusy: false,
    compareEnabled: true,
    canUndoDelete: false,
    capabilities: caps,
    actions: stubActions(),
  });
}

describe("能力判定", () => {
  it("读类动作在两种能力下都放行", () => {
    for (const id of Object.keys(BROWSE_ACTION_REQUIRES) as BrowseActionId[]) {
      if (BROWSE_ACTION_REQUIRES[id] !== "read") continue;
      expect(isBrowseActionAllowed(id, FULL_BROWSE)).toBe(true);
      expect(isBrowseActionAllowed(id, READ_ONLY_BROWSE)).toBe(true);
    }
  });

  it("写类动作只在全量能力下放行", () => {
    for (const id of Object.keys(BROWSE_ACTION_REQUIRES) as BrowseActionId[]) {
      if (BROWSE_ACTION_REQUIRES[id] !== "write") continue;
      expect(isBrowseActionAllowed(id, FULL_BROWSE)).toBe(true);
      expect(isBrowseActionAllowed(id, READ_ONLY_BROWSE)).toBe(false);
    }
  });

  it("删除类动作只在全量能力下放行", () => {
    expect(isBrowseActionAllowed("delete", FULL_BROWSE)).toBe(true);
    expect(isBrowseActionAllowed("deletePermanent", FULL_BROWSE)).toBe(true);
    expect(isBrowseActionAllowed("delete", READ_ONLY_BROWSE)).toBe(false);
    expect(isBrowseActionAllowed("deletePermanent", READ_ONLY_BROWSE)).toBe(false);
  });

  it("browseActionsFor 保持原顺序并过滤", () => {
    const ids: BrowseActionId[] = ["open", "rename", "copyPath", "delete", "terminal"];
    expect(browseActionsFor(ids, READ_ONLY_BROWSE)).toEqual(["open", "copyPath", "terminal"]);
    expect(browseActionsFor(ids, FULL_BROWSE)).toEqual(ids);
  });

  it("CAPSULE_BROWSE：放行浏览与安全写（新建/重命名/粘贴/传输），删除仍禁止", () => {
    for (const id of Object.keys(BROWSE_ACTION_REQUIRES) as BrowseActionId[]) {
      const level = BROWSE_ACTION_REQUIRES[id];
      if (level === "read" || level === "write") {
        expect(isBrowseActionAllowed(id, CAPSULE_BROWSE)).toBe(true);
      } else {
        expect(isBrowseActionAllowed(id, CAPSULE_BROWSE)).toBe(false);
      }
    }
    expect(isBrowseActionAllowed("delete", CAPSULE_BROWSE)).toBe(false);
    expect(isBrowseActionAllowed("deletePermanent", CAPSULE_BROWSE)).toBe(false);
    for (const id of ["rename", "paste", "newFolder", "transferCopy", "transferMove"] as const) {
      expect(isBrowseActionAllowed(id, CAPSULE_BROWSE)).toBe(true);
    }
  });
});

describe("文件条目菜单门控", () => {
  it("FULL_BROWSE 保留全部写入 / 删除 / 传输入口", () => {
    const fileKeys = allKeys(menu(FULL_BROWSE, stubContext()));
    for (const key of [
      "cut",
      "copy",
      "copyTo",
      "moveTo",
      "rename",
      "delete",
      "deletePermanent",
    ]) {
      expect(fileKeys).toContain(key);
    }
    // 粘贴到目录只在单目录条目上出现。
    const dirContext = stubContext({
      entry: {
        name: "Docs",
        kind: "dir",
        ext: "",
        size: null,
        modifiedMs: 1,
        hidden: false,
        category: "folder",
      },
      selection: ["D:\\lab\\Docs"],
    });
    expect(allKeys(menu(FULL_BROWSE, dirContext))).toContain("pasteTo");
  });

  it("READ_ONLY_BROWSE 不出现写入 / 删除 / 新建 / 传输 / 剪切入口", () => {
    const keys = allKeys(menu(READ_ONLY_BROWSE, stubContext()));
    for (const key of [
      "cut",
      "pasteTo",
      "copyTo",
      "moveTo",
      "rename",
      "batchRename",
      "delete",
      "deletePermanent",
      "newDir",
      "newText",
      "newMarkdown",
    ]) {
      expect(keys).not.toContain(key);
    }
    // 只读入口保留。
    for (const key of ["open", "openWith", "preview", "copy", "terminal", "reveal", "props", "nativeProps"]) {
      expect(keys).toContain(key);
    }
  });

  it("READ_ONLY_BROWSE 的空白菜单不出现粘贴与新建", () => {
    const blank = stubContext({ entry: null, selection: [] });
    const keys = allKeys(menu(READ_ONLY_BROWSE, blank));
    expect(keys).not.toContain("paste");
    expect(keys).not.toContain("newDir");
    expect(keys).not.toContain("newText");
    expect(keys).not.toContain("newMarkdown");
  });

  it("缺省 capabilities 时按 FULL_BROWSE 输出（与现网一致）", () => {
    const keys = allKeys(
      buildFileContextMenu({
        context: stubContext(),
        tab: stubTab(),
        t,
        pasteEnabled: true,
        cutCount: 0,
        systemExportSupported: false,
        systemExportBusy: false,
        compareEnabled: true,
        canUndoDelete: false,
        actions: stubActions(),
      }),
    );
    expect(keys).toContain("rename");
    expect(keys).toContain("delete");
  });

  it("CAPSULE_BROWSE 菜单：出现重命名/粘贴/新建，不出现删除入口", () => {
    const keys = allKeys(menu(CAPSULE_BROWSE, stubContext()));
    for (const key of ["rename", "cut", "copy", "copyTo", "moveTo"]) {
      expect(keys).toContain(key);
    }
    expect(keys).not.toContain("delete");
    expect(keys).not.toContain("deletePermanent");
    const blankKeys = allKeys(menu(CAPSULE_BROWSE, stubContext({ entry: null, selection: [] })));
    expect(blankKeys).toContain("paste");
    expect(blankKeys).toContain("newDir");
    expect(blankKeys).not.toContain("delete");
  });
});
