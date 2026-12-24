//! 桌面舱纯函数：分区计数、默认落点、最近文件、今日待办与搜索结果跳转计划。

import { describe, expect, it } from "vitest";
import type { CabinAgendaTask, DesktopFileItem } from "../../lib/bridge/desktopLayer";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import {
  filterZone,
  isDueOnDay,
  pickInitialZone,
  planSearchOpen,
  recentFiles,
  resolveSceneZone,
  todayTasks,
  visibleCabinZones,
  visibleZoneDefs,
  zoneCounts,
} from "./cabinModel";

function file(id: string, zone: DesktopFileItem["zone"], modified = 0): DesktopFileItem {
  return {
    id,
    name: id,
    path: `C:/Desktop/${id}`,
    is_dir: false,
    ext: id.split(".").pop() ?? "",
    size: 10,
    modified_ms: modified,
    zone,
  };
}

function task(id: string, due: Date, status = "todo"): CabinAgendaTask {
  return {
    id,
    title: `任务 ${id}`,
    due_at: Number.isNaN(due.getTime()) ? "not-a-date" : due.toISOString(),
    status,
    priority: 0,
    category: "work",
  };
}

describe("zones", () => {
  const items = [file("a", "dev", 10), file("b", "docs", 30), file("c", "docs", 20), file("d", "inbox", 5)];

  it("counts and filters by zone", () => {
    expect(zoneCounts(items)).toEqual({ dev: 1, docs: 2, apps: 0, inbox: 1 });
    expect(filterZone(items, "docs").map((item) => item.id)).toEqual(["b", "c"]);
  });

  it("picks docs first, then first non-empty zone, falling back to docs", () => {
    expect(pickInitialZone(items)).toBe("docs");
    expect(pickInitialZone([file("a", "dev")])).toBe("dev");
    expect(pickInitialZone([file("a", "apps")])).toBe("apps");
    expect(pickInitialZone([])).toBe("docs");
  });

  it("returns recent files by modified time descending", () => {
    expect(recentFiles(items, 2).map((item) => item.id)).toEqual(["b", "c"]);
  });
});

describe("scene zones", () => {
  it("daily 显示全部分区；coding 隐藏文档资料；writing 隐藏开发项目；focus 无分区", () => {
    expect(visibleCabinZones("daily")).toEqual(["dev", "docs", "apps", "inbox"]);
    expect(visibleCabinZones("coding")).toEqual(["dev", "apps", "inbox"]);
    expect(visibleCabinZones("writing")).toEqual(["docs", "apps", "inbox"]);
    expect(visibleCabinZones("focus")).toEqual([]);
    expect(visibleCabinZones("unknown")).toEqual(["dev", "docs", "apps", "inbox"]);
    expect(visibleZoneDefs("coding").map((zone) => zone.key)).toEqual(["dev", "apps", "inbox"]);
  });

  it("场景落点：保留可见当前分区，否则取首个非空可见分区，无分区返回 null", () => {
    const counts = { dev: 0, docs: 2, apps: 1, inbox: 0 };
    expect(resolveSceneZone("daily", "docs", counts)).toBe("docs");
    expect(resolveSceneZone("coding", "docs", counts)).toBe("apps");
    expect(resolveSceneZone("writing", "dev", counts)).toBe("docs");
    expect(resolveSceneZone("coding", "apps", counts)).toBe("apps");
    expect(resolveSceneZone("focus", "docs", counts)).toBeNull();
  });
});

describe("todayTasks", () => {
  const now = new Date(2026, 11, 19, 12, 0, 0);

  it("keeps only tasks due on the same local day and counts done", () => {
    const tasks = [
      task("done", new Date(2026, 11, 19, 9, 0), "done"),
      task("todo", new Date(2026, 11, 19, 18, 0)),
      task("tomorrow", new Date(2026, 11, 20, 9, 0)),
      task("invalid", new Date(Number.NaN)),
    ];
    const result = todayTasks(tasks, now);
    expect(result.total).toBe(2);
    expect(result.done).toBe(1);
    expect(result.items.map((item) => item.id)).toEqual(["todo", "done"]);
    expect(isDueOnDay(tasks[2].due_at, now)).toBe(false);
  });

  it("handles tasks without any due day", () => {
    expect(todayTasks([], now)).toEqual({ items: [], done: 0, total: 0 });
  });
});

function searchItem(overrides: Partial<GlobalSearchResult>): GlobalSearchResult {
  return {
    id: "id-1",
    category: "tasks",
    kind: "task",
    title: "标题",
    subtitle: "",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: "task-1",
    parent_id: null,
    workspace_project_id: null,
    ...overrides,
  };
}

describe("planSearchOpen", () => {
  it("launches apps through the unified navigator", () => {
    expect(planSearchOpen(searchItem({ category: "apps", kind: "application" }), "q")).toEqual({
      kind: "app",
      targetId: "task-1",
    });
  });

  it("routes tasks and shelf hits to the workbench locate contract", () => {
    const plan = planSearchOpen(
      searchItem({ category: "notes", kind: "note", target_id: "note-9", parent_id: "p-1" }),
      "周报",
    );
    expect(plan).toEqual({
      kind: "workbench",
      target: {
        tab: "inbox",
        locate: {
          category: "notes",
          id: "note-9",
          kind: "note",
          parentId: "p-1",
          workspaceProjectId: null,
          keyword: "周报",
        },
      },
    });
  });

  it("keeps planning project scope and agent focus context", () => {
    const planning = planSearchOpen(
      searchItem({ category: "planning", kind: "feature", target_id: "f-1", parent_id: "plan-1", workspace_project_id: "wp-1" }),
      "k",
    );
    expect(planning.kind).toBe("workbench");
    if (planning.kind === "workbench") {
      expect(planning.target.tab).toBe("roadmap");
      expect(planning.target.locate?.workspaceProjectId).toBe("wp-1");
    }
    const agent = planSearchOpen(
      searchItem({ category: "agents", kind: "run", id: "run-1", target_id: "session-1", parent_id: "src-1" }),
      "a",
    );
    expect(agent).toEqual({
      kind: "workbench",
      target: { tab: "agents", sourceId: "src-1", sessionId: "session-1", refId: "run-1" },
    });
  });

  it("reports unsupported categories instead of faking navigation", () => {
    expect(planSearchOpen(searchItem({ category: "clipboard", kind: "image" }), "")).not.toEqual({ kind: "unsupported" });
    expect(planSearchOpen(searchItem({ category: "mystery", kind: "x" }), "")).toEqual({ kind: "unsupported" });
  });
});