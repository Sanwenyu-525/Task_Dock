//! 功能目录契约测试：12 项核心功能数量锁定、ID 唯一性、字段与状态口径校验。
//! 这是「防止后续迭代遗漏核心功能」的自动化防线（规划页与 ROADMAP.md 均派生自此处）。

import { describe, expect, it } from "vitest";
import {
  CATEGORY_META,
  CATEGORY_ORDER,
  CORE_FEATURE_COUNT,
  CORE_FEATURE_IDS,
  FEATURE_CATALOG,
  featureCatalogSummary,
  featuresByCategory,
  getFeatureById,
  type FeatureStatus,
} from "./featureCatalog";

describe("12 项核心功能登记", () => {
  it("核心功能常量数量锁定为 12", () => {
    expect(CORE_FEATURE_COUNT).toBe(12);
    expect(CORE_FEATURE_IDS).toHaveLength(12);
  });

  it("12 个固定 ID 在目录中全部存在且不重复登记", () => {
    for (const id of CORE_FEATURE_IDS) {
      expect(getFeatureById(id), `核心功能 ${id} 未登记`).toBeTruthy();
    }
    // 核心功能按 P0/P1/P2 分属 core/workflow/info 三个分区，
    // 「核心」由固定 ID 集合定义，而不是某个单一分类
    const idsInCatalog = FEATURE_CATALOG.map((f) => f.id);
    const coreOccurrences = idsInCatalog.filter((id) => (CORE_FEATURE_IDS as readonly string[]).includes(id));
    expect(coreOccurrences).toHaveLength(12);
  });

  it("P0 五项登记在 core 分区，P1/P2 核心项分属 workflow/info 分区", () => {
    for (const id of CORE_FEATURE_IDS) {
      const f = getFeatureById(id)!;
      if (f.priority === "P0") expect(f.category, `${id}`).toBe("core");
      if (f.priority === "P1") expect(f.category, `${id}`).toBe("workflow");
      if (f.priority === "P2") expect(f.category, `${id}`).toBe("info");
    }
  });

  it("12 项核心功能 P0/P1/P2 分层正确（5 + 5 + 2）", () => {
    const byPriority = { P0: 0, P1: 0, P2: 0 } as Record<string, number>;
    for (const id of CORE_FEATURE_IDS) {
      const f = getFeatureById(id)!;
      byPriority[f.priority] += 1;
    }
    expect(byPriority.P0).toBe(5);
    expect(byPriority.P1).toBe(5);
    expect(byPriority.P2).toBe(2);
  });

  it("全局搜索固定 ID 不重命名，且属于 P1 / workflow", () => {
    expect(CORE_FEATURE_IDS).toContain("core.global-search");
    const f = getFeatureById("core.global-search")!;
    expect(f.title).toBe("全局搜索");
    expect(f.priority).toBe("P1");
    expect(f.category).toBe("workflow");
    // v0.9：统一检索层与八类跳转落地；已发现应用/FTS5 仍在缺口清单 → partial
    expect(f.status).toBe("partial");
  });

  it("快速笔记与生活例行事项保持 P2 / info", () => {
    for (const id of ["core.quick-notes", "core.life-routines"]) {
      const f = getFeatureById(id)!;
      expect(f.priority, `${id} 优先级`).toBe("P2");
      expect(f.category, `${id} 分类`).toBe("info");
    }
  });

  it("已实现的核心功能没有被错误标记为待开发（行动中心已落地）", () => {
    const actionCenter = getFeatureById("core.agent-action-center");
    expect(actionCenter?.status).toBe("implemented");
    expect(actionCenter?.verification).toBe("verified");
    expect(actionCenter?.existingFeatures.length).toBeGreaterThan(0);
  });

  it("全局快速捕获已落地为独立捕获窗口（不再以 partial 登记）", () => {
    const f = getFeatureById("core.quick-capture")!;
    expect(f.status).toBe("implemented");
    // 真机冒烟尚未完成：已实现 ≠ 已通过验收，verification 必须保持 unverified
    expect(f.verification).toBe("unverified");
    expect(f.existingFeatures.length, "已实现须列出现有能力").toBeGreaterThan(0);
    expect(f.missingFeatures, "已实现不应有缺口").toHaveLength(0);
    const capabilities = f.existingFeatures.join(" ");
    expect(capabilities).toMatch(/独立捕获窗口/);
    expect(capabilities).toMatch(/五种类型/);
    expect(capabilities).toMatch(/收集箱/);
    expect(capabilities).toMatch(/幂等/);
    const entries = (f.entryPoints ?? []).join(" ");
    expect(entries).toMatch(/Ctrl\+Shift\+Space/);
    expect(entries).toMatch(/收集箱/);
    // 旧行为（热键展开主窗并聚焦快速录入）不得再作为现有能力出现
    expect(capabilities).not.toMatch(/显示主窗并聚焦快速录入框/);
  });

  it("部分实现的核心功能都能列出具体缺口", () => {
    const partialCore = CORE_FEATURE_IDS.map((id) => getFeatureById(id)!).filter(
      (f) => f.status === "partial",
    );
    // 复核结论：场景工作区 / 现场恢复 / 智能提醒 / 通知聚合 / 生活例行 / 文件暂存架 / 一键工作流 / 全局搜索 为 partial（快速捕获已落地）
    expect(partialCore.map((f) => f.id).sort()).toEqual(
      [
        "core.scenario-workspace",
        "core.workspace-restore",
        "core.smart-reminders",
        "core.notification-aggregation",
        "core.life-routines",
        "core.file-shelf",
        "core.one-click-workflow",
        "core.global-search",
      ].sort(),
    );
    for (const f of partialCore) {
      expect(f.existingFeatures.length, `${f.id} 应列出已有能力`).toBeGreaterThan(0);
      expect(f.missingFeatures.length, `${f.id} 应列出剩余缺口`).toBeGreaterThan(0);
    }
  });

  it("Gemini CLI 适配器已落地为 implemented，但真实会话仍为 unverified", () => {
    const f = getFeatureById("agent.gemini-cli")!;
    expect(f.status).toBe("implemented");
    expect(f.verification).toBe("unverified");
    expect(f.blockedReason).toBeUndefined();
    expect(f.existingFeatures.length, "已实现须列出现有能力").toBeGreaterThan(0);
    expect(f.missingFeatures, "已实现不应再登记实现缺口").toHaveLength(0);
    // 过时的受阻 / 待开发结论不得再作为功能说明出现
    expect(f.detail).not.toMatch(/未见官方 hooks/);
    expect(f.detail).not.toMatch(/适配器待开发/);
  });
});

describe("目录结构契约", () => {
  it("全目录 ID 唯一", () => {
    const ids = FEATURE_CATALOG.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("全目录功能名称唯一", () => {
    const titles = FEATURE_CATALOG.map((f) => f.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("七个分类均有条目且元数据齐全", () => {
    for (const c of CATEGORY_ORDER) {
      expect(CATEGORY_META[c].label.length).toBeGreaterThan(0);
      expect(CATEGORY_META[c].description.length).toBeGreaterThan(0);
    }
    const groups = featuresByCategory();
    expect(groups.map((g) => g.category)).toEqual([...CATEGORY_ORDER]);
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(FEATURE_CATALOG.length);
  });

  it("七个展示分区条目数为 core 9 / workbench 9 / workflow 16 / info 3 / agent 11 / ecosystem 5 / system 9", () => {
    const counts = Object.fromEntries(
      featuresByCategory().map((g) => [g.category, g.items.length]),
    );
    expect(counts).toEqual({
      core: 9,
      workbench: 9,
      workflow: 16,
      info: 3,
      agent: 11,
      ecosystem: 5,
      system: 9,
    });
  });

  it("每项必备字段非空", () => {
    for (const f of FEATURE_CATALOG) {
      expect(f.title.trim().length, `${f.id} title`).toBeGreaterThan(0);
      expect(f.description.trim().length, `${f.id} description`).toBeGreaterThan(0);
      expect(f.detail.trim().length, `${f.id} detail`).toBeGreaterThan(0);
      expect(f.acceptanceCriteria.length, `${f.id} acceptanceCriteria`).toBeGreaterThan(0);
      expect(f.dependencies.length, `${f.id} dependencies`).toBeGreaterThan(0);
    }
  });

  it("状态取值合法且符合状态约束", () => {
    const validStatus: FeatureStatus[] = ["implemented", "partial", "planned", "blocked"];
    for (const f of FEATURE_CATALOG) {
      expect(validStatus).toContain(f.status);
      if (f.status === "implemented") {
        expect(f.existingFeatures.length, `${f.id} 已实现须有 existingFeatures`).toBeGreaterThan(0);
        expect(f.missingFeatures, `${f.id} 已实现不应有缺口`).toHaveLength(0);
        expect(f.entryPoints?.length, `${f.id} 已实现须给出入口`).toBeGreaterThan(0);
      }
      if (f.status === "partial") {
        expect(f.existingFeatures.length, `${f.id}`).toBeGreaterThan(0);
        expect(f.missingFeatures.length, `${f.id}`).toBeGreaterThan(0);
        // 部分实现必须给出真实可用入口：没有入口的能力应登记为 planned，
        // 不能以「partial」表示「只有数据层/设计稿」。
        expect(f.entryPoints?.length, `${f.id} 部分实现须给出入口`).toBeGreaterThan(0);
      }
      if (f.status === "planned") {
        expect(f.missingFeatures.length, `${f.id} 待开发须登记剩余工作`).toBeGreaterThan(0);
      }
      if (f.status === "blocked") {
        expect((f.blockedReason ?? "").length, `${f.id} 受阻须说明原因`).toBeGreaterThan(0);
      }
    }
    // 注意：不要求真实目录必须包含 blocked 项——四种状态是合法取值，
    // 而不是目录必须长期持有的条目；未来受阻项全部解除后测试不应失败。
  });

  it("verification 取值合法，已验证项必须已实现", () => {
    for (const f of FEATURE_CATALOG) {
      expect(["verified", "unverified"]).toContain(f.verification);
      if (f.verification === "verified") {
        expect(f.status, `${f.id} 未实现不应标记已验证`).toBe("implemented");
      }
    }
  });

  it("优先级取值合法", () => {
    for (const f of FEATURE_CATALOG) {
      expect(["P0", "P1", "P2"]).toContain(f.priority);
    }
  });
});

describe("2026-11-16 路线图补登", () => {
  /** 本轮补登的 15 项（ID → 分类 / 状态 / 优先级），锁定真实代码证据对应的结论 */
  const EXPECTED: Array<[string, string, FeatureStatus, string]> = [
    ["workbench.unified", "workbench", "implemented", "P0"],
    ["workbench.projects", "workbench", "partial", "P0"],
    ["workbench.files", "workbench", "implemented", "P0"],
    ["create.novel", "workbench", "partial", "P1"],
    ["create.game", "workbench", "partial", "P1"],
    ["create.ai-comic", "workbench", "partial", "P1"],
    ["capture.clipboard", "core", "implemented", "P0"],
    ["core.app-launcher", "core", "partial", "P0"],
    ["agent.builtin", "agent", "planned", "P1"],
    ["agent.relay", "agent", "planned", "P1"],
    ["mobile.companion", "system", "partial", "P1"],
    ["mobile.virtual-display", "system", "implemented", "P1"],
    ["system.resources", "system", "implemented", "P1"],
    ["system.diagnostics", "system", "implemented", "P2"],
    ["system.backup", "system", "implemented", "P1"],
  ];

  it("补登条目全部存在，分类/状态/优先级与代码证据一致", () => {
    for (const [id, category, status, priority] of EXPECTED) {
      const f = getFeatureById(id);
      expect(f, `${id} 未登记`).toBeTruthy();
      expect(f!.title.trim().length, `${id} title`).toBeGreaterThan(0);
      expect(f!.description.trim().length, `${id} description`).toBeGreaterThan(0);
      expect(f!.detail.trim().length, `${id} detail`).toBeGreaterThan(0);
      expect(f!.category, `${id} category`).toBe(category);
      expect(f!.status, `${id} status`).toBe(status);
      expect(f!.priority, `${id} priority`).toBe(priority);
      expect(f!.dependencies.length, `${id} dependencies`).toBeGreaterThan(0);
      expect(f!.acceptanceCriteria.length, `${id} acceptanceCriteria`).toBeGreaterThan(0);
      if (status !== "planned") {
        expect(f!.entryPoints?.length, `${id} entryPoints`).toBeGreaterThan(0);
      }
    }
    expect(EXPECTED).toHaveLength(15);
  });

  it("新增条目没有重复登记既有能力：标题与核心 12 项不重叠", () => {
    const newIds = EXPECTED.map(([id]) => id);
    expect(newIds.some((id) => (CORE_FEATURE_IDS as readonly string[]).includes(id))).toBe(false);
    // 统一工作台不是开发工作台；项目工作空间不是小说/游戏/漫剧工作台；剪贴板本体不是查看器。
    expect(getFeatureById("workbench.unified")!.title).not.toBe(getFeatureById("core.dev-workbench")!.title);
    expect(getFeatureById("workbench.projects")!.title).not.toBe(getFeatureById("create.novel")!.title);
    expect(getFeatureById("capture.clipboard")!.id).not.toBe(getFeatureById("ux.clipboard-viewers")!.id);
  });
});

describe("2026-11-18 全量功能补登", () => {
  /** 本轮补登的 12 项（ID → 分类 / 状态 / 优先级），锁定「现有功能全部进入内置路线图」 */
  const EXPECTED: Array<[string, string, FeatureStatus, string]> = [
    ["core.tasks", "core", "implemented", "P0"],
    ["workbench.shell", "workbench", "implemented", "P0"],
    ["workbench.planning-center", "workbench", "implemented", "P1"],
    ["capability.center", "workbench", "implemented", "P1"],
    ["life.purchases", "info", "partial", "P1"],
    ["agent.monitoring", "agent", "implemented", "P1"],
    ["ux.theme-system", "workflow", "implemented", "P1"],
    ["ux.navigation-customization", "workflow", "implemented", "P2"],
    ["ux.history-center", "workflow", "implemented", "P2"],
    ["system.audio", "system", "implemented", "P2"],
    ["system.tray-autostart", "system", "implemented", "P2"],
    ["system.settings", "system", "implemented", "P2"],
  ];

  it("补登条目全部存在，分类/状态/优先级与代码证据一致", () => {
    for (const [id, category, status, priority] of EXPECTED) {
      const f = getFeatureById(id);
      expect(f, `${id} 未登记`).toBeTruthy();
      expect(f!.title.trim().length, `${id} title`).toBeGreaterThan(0);
      expect(f!.description.trim().length, `${id} description`).toBeGreaterThan(0);
      expect(f!.detail.trim().length, `${id} detail`).toBeGreaterThan(0);
      expect(f!.category, `${id} category`).toBe(category);
      expect(f!.status, `${id} status`).toBe(status);
      expect(f!.priority, `${id} priority`).toBe(priority);
      expect(f!.dependencies.length, `${id} dependencies`).toBeGreaterThan(0);
      expect(f!.acceptanceCriteria.length, `${id} acceptanceCriteria`).toBeGreaterThan(0);
      expect(f!.entryPoints?.length, `${id} entryPoints`).toBeGreaterThan(0);
    }
    expect(EXPECTED).toHaveLength(12);
  });

  it("导航入口与产品底座均已覆盖，且不与 12 项核心 ID 重复", () => {
    const ids = EXPECTED.map(([id]) => id);
    expect(ids.some((id) => (CORE_FEATURE_IDS as readonly string[]).includes(id))).toBe(false);
    for (const id of ["core.tasks", "life.purchases", "agent.monitoring", "ux.history-center", "workbench.planning-center", "capability.center", "system.settings"]) {
      expect(getFeatureById(id), `导航/主功能 ${id} 未登记`).toBeTruthy();
    }
  });
});

describe("统计摘要", () => {
  it("全目录状态计数与验收基线一致（62 = 33 + 24 + 5 + 0）", () => {
    const s = featureCatalogSummary();
    expect(s.total).toBe(62);
    // coreTotal 是 CORE_FEATURE_IDS 锁定的 12 项核心功能，与目录总数无关
    expect(s.coreTotal).toBe(12);
    // v0.10（2026-11-04 七项功能验收整改）：专注与休息、快速笔记、Agent 工作时间统计、
    // 任务统计与效率分析、自定义全局快捷键 planned→implemented；
    // 多语言 i18n（主壳未抽取）、桌面微件库（无独立宿主窗口）planned→partial。
    // 2026-11-05 轨道 A：Claude Code / Cursor / Gemini CLI 适配器已落地，目录同步
    // planned→implemented；真实会话事件仍未联调，verification 保持 unverified。
    // 2026-11-06 v0.11 第一轮：新增 agent.mcp-server（partial）、ux.help-center（partial）、
    // ux.onboarding（implemented，unverified）；三项真实 UI 验收均待真机，verification 保持 unverified。
    // 2026-11-08 v0.11 第三轮：新增 ux.command-palette（implemented，unverified）。
    // 2026-11-12：新增 core.dev-workbench（partial，P0 闭环已实现，P1 上下文能力与真机验收未做）。
    // 2026-11-11：新增 ux.command-phrases（implemented，unverified，CDP 走查待执行）。
    // 2026-11-16 路线图数据治理：按真实代码补登 15 项（统一工作台/项目工作空间/文件工作区/
    // 小说/游戏/漫剧/智能剪贴板/应用启动/内置 Agent/Relay/移动端/虚拟屏/资源/诊断/备份），
    // 新增「工作台与专业创作」「设备、系统与数据」两个分区；帮助教程计数由 25 更正为 27，
    // 补充「能力导览」后为 28 篇（24 verified / 1 needs_review / 3 draft）。
    // 2026-11-18 用户要求「现有功能全部进入内置路线图」：补登 12 项产品底座与导航入口
    // （任务主线、窗口胶囊、规划中心、能力中心、生活、Agent 监控、主题、导航自定义、
    // 历史中心、音频、托盘自启、设置中心），全部保持 unverified（未做新增真机走查）。
    expect(s.implemented).toBe(33);
    expect(s.partial).toBe(24);
    expect(s.planned).toBe(5);
    expect(s.blocked).toBe(0);
    // 状态计数之和必须等于总功能数
    expect(s.implemented + s.partial + s.planned + s.blocked).toBe(s.total);
    // 真机走查（2026-11-04）通过的 5 项 implemented 记为 verified；
    // v0.11 新增五项（mcp-server / help-center / onboarding / command-palette / command-phrases）
    // 自动化测试已具备但真机未走查，保持 unverified
    // core.dev-workbench 仍是 partial（P1 项目/Git/测试归集未做），按契约保持 unverified；
    // 其已实现的 P0 闭环另有隔离实例真机证据（见 tmp/acceptance/dev-workbench-p0/）。
    // 2026-11-16 新增 verified 2 项：智能剪贴板（五轮 GUI 联合验收 + 真机剪贴板证据）、
    // 备份与恢复（P1-04 PASS：真机 78.44MB 全量恢复 14.28s，边界见条目 detail）。
    expect(s.verified).toBe(10);
    expect(s.unverified).toBe(52);
    expect(s.verified + s.unverified).toBe(s.total);
  });

  it("按 id 查找命中", () => {
    expect(getFeatureById("core.focus-timer")?.title).toBe("专注与休息");
    expect(getFeatureById("not-exist")).toBeUndefined();
  });
});

it("工作台目录只宣传单一完整宿主与可发现的胶囊入口", () => {
  const unified = getFeatureById("workbench.unified")!;
  const shell = getFeatureById("workbench.shell")!;
  expect(unified.description).toContain("全部完整功能");
  expect(unified.entryPoints?.join(" ")).toContain("Ctrl+Alt+T");
  expect(shell.entryPoints?.join(" ")).toContain("显示胶囊");
  for (const feature of [unified, shell]) {
    expect(feature.entryPoints?.join(" ")).not.toMatch(/完整模式|紧凑模式|极简悬浮/);
    expect(feature.existingFeatures.join(" ")).not.toMatch(/三种产品形态|三层形态|CompactView|MinimalView/);
  }
});
