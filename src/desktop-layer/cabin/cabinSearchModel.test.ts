//! 桌面舱全量搜索模型单测：token 拆分、AND 匹配、本地分组、后端去重与扁平展开。

import { describe, expect, it } from "vitest";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import type { ShelfItem } from "../../lib/contracts/models";
import type { CabinZone } from "./cabinModel";
import type { CommandRow } from "./cabinSearchModel";
import {
  buildLocalSections,
  flattenSections,
  matchTokens,
  mergeGlobalSections,
  tokenizeQuery,
} from "./cabinSearchModel";

const ZONE_LABELS: Record<CabinZone, string> = {
  dev: "开发项目",
  docs: "文档资料",
  apps: "常用应用",
  inbox: "待整理",
};

function file(id: string, zone: CabinZone, name = id, ext = ""): DesktopFileItem {
  return {
    id,
    name,
    path: `C:/Desktop/${id}`,
    is_dir: false,
    ext,
    size: 1,
    modified_ms: 0,
    zone,
  };
}

function shelf(id: string, name: string): ShelfItem {
  return {
    id,
    kind: "file",
    display_name: name,
    source_kind: "manual",
    storage_mode: "reference",
    original_path: `C:/Desktop/${id}`,
    managed_path: null,
    content: null,
    byte_size: 12,
    file_ext: "md",
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: null,
    scene_id: null,
    note: "",
    expire_at: null,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
  };
}

const COMMANDS: CommandRow[] = [
  {
    kind: "command",
    id: "tidy",
    label: "一键整理桌面",
    desc: "归位待整理散文件",
    hint: "整理",
    aliases: ["整理", "清理", "收纳", "tidy"],
  },
  {
    kind: "command",
    id: "focus-toggle",
    label: "开始专注",
    desc: "进入专注会话",
    hint: "专注",
    aliases: ["专注", "番茄", "沉浸", "focus"],
  },
];

describe("tokenizeQuery", () => {
  it("按空白拆分并统一小写，过滤空 token", () => {
    expect(tokenizeQuery("  Focus  番茄 ")).toEqual(["focus", "番茄"]);
    expect(tokenizeQuery("")).toEqual([]);
  });
});

describe("matchTokens", () => {
  it("AND 匹配：每个 token 都要出现，大小写不敏感", () => {
    expect(matchTokens("开始专注 Focus 会话", ["focus", "专注"])).toBe(true);
    expect(matchTokens("开始专注", ["focus"])).toBe(false);
    expect(matchTokens("任意", [])).toBe(true);
  });
});

describe("buildLocalSections", () => {
  const files = [
    file("f1", "docs", "周报.md", "md"),
    file("f2", "dev", "Task_Dock", ""),
    file("f3", "inbox", "截图.png", "png"),
  ];
  const shelfItems = [shelf("s1", "会议纪要.md"), shelf("s2", "资料.zip")];

  it("分组顺序为快捷指令 → 桌面文件 → 暂存托盘，空分组省略", () => {
    const sections = buildLocalSections("tidy", files, ZONE_LABELS, shelfItems, COMMANDS);
    expect(sections.map((section) => section.id)).toEqual(["commands"]);
    expect(sections[0].rows[0].kind).toBe("command");
  });

  it("文件按名称、扩展名、分区中文名命中", () => {
    const byName = buildLocalSections("周报", files, ZONE_LABELS, shelfItems, COMMANDS);
    expect(byName[0].rows.map((row) => row.kind === "file" && row.item.id)).toEqual(["f1"]);

    const byZone = buildLocalSections("文档资料", files, ZONE_LABELS, shelfItems, COMMANDS);
    expect(byZone[0].rows.map((row) => row.kind === "file" && row.item.id)).toEqual(["f1"]);

    const byExt = buildLocalSections("png", files, ZONE_LABELS, shelfItems, COMMANDS);
    expect(byExt[0].rows.map((row) => row.kind === "file" && row.item.id)).toEqual(["f3"]);
  });

  it("暂存项按名称/扩展名命中，独立成组", () => {
    const sections = buildLocalSections("会议", files, ZONE_LABELS, shelfItems, COMMANDS);
    expect(sections.map((section) => section.id)).toEqual(["shelf"]);
    const row = sections[0].rows[0];
    expect(row.kind === "shelf" && row.item.id).toBe("s1");
  });

  it("多关键词 AND：缺任一 token 的条目不出现", () => {
    const sections = buildLocalSections("周报 md", files, ZONE_LABELS, shelfItems, COMMANDS);
    const fileRows = sections.flatMap((section) => section.rows).filter((row) => row.kind === "file");
    expect(fileRows.map((row) => row.kind === "file" && row.item.id)).toEqual(["f1"]);

    const none = buildLocalSections("周报 png", files, ZONE_LABELS, shelfItems, COMMANDS);
    expect(none).toEqual([]);
  });

  it("别名命中指令", () => {
    const byAlias = buildLocalSections("tidy", files, ZONE_LABELS, shelfItems, COMMANDS);
    expect(byAlias[0].rows[0].kind).toBe("command");
    expect(byAlias[0].rows[0].kind === "command" && byAlias[0].rows[0].id).toBe("tidy");
  });
});

describe("mergeGlobalSections", () => {
  it("本地暂存项在后端 shelf 分组中去重，其余后端结果原样保留", () => {
    const local = buildLocalSections("会议", [], ZONE_LABELS, [shelf("s1", "会议纪要.md")], []);
    const groups = [
      {
        category: "shelf",
        has_more: false,
        items: [
          { id: "s1", category: "shelf", kind: "file", title: "会议纪要.md", subtitle: "", snippet: "", occurred_at: null, status: null, priority: null, target_id: "s1", parent_id: null, workspace_project_id: null },
          { id: "s9", category: "shelf", kind: "file", title: "其他暂存", subtitle: "", snippet: "", occurred_at: null, status: null, priority: null, target_id: "s9", parent_id: null, workspace_project_id: null },
        ],
      },
      {
        category: "tasks",
        has_more: false,
        items: [
          { id: "t1", category: "tasks", kind: "task", title: "写周报", subtitle: "", snippet: "", occurred_at: null, status: null, priority: null, target_id: "t1", parent_id: null, workspace_project_id: null },
        ],
      },
    ];
    const sections = mergeGlobalSections(local, groups, new Set(["s1"]));
    const shelfSection = sections.find((section) => section.id === "global-shelf");
    expect(shelfSection?.rows.map((row) => row.kind === "global" && row.item.id)).toEqual(["s9"]);
    const taskSection = sections.find((section) => section.id === "global-tasks");
    expect(taskSection?.rows.length).toBe(1);
  });

  it("后端分组去重后为空则不输出分组", () => {
    const sections = mergeGlobalSections([], [{ category: "shelf", has_more: false, items: [] }], new Set());
    expect(sections).toEqual([]);
  });
});

describe("flattenSections", () => {
  it("扁平展开所有分组行", () => {
    const sections = buildLocalSections("md", [file("f1", "docs", "a.md", "md")], ZONE_LABELS, [shelf("s1", "b.md")], COMMANDS);
    const rows = flattenSections(sections);
    expect(rows.length).toBe(2);
  });
});
