/**
 * 预览注册表完整性：25 个公共组件全部登记，并包含 7 个受控业务预览。
 * 这是防止「新增组件忘记接预览」与「假交互」的门禁测试。
 */

import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";

import { BUILTIN_MANIFEST } from "../../../lib/componentLibrary/builtinManifest.generated";
import {
  defaultEditableValues,
  initialEditableValues,
} from "../../../lib/componentLibrary/previewState";
import { PREVIEW_REGISTRY } from "./registry";
import type { PreviewScenario } from "./types";

function emptyFunction(value: unknown): boolean {
  if (typeof value !== "function") return false;
  const source = value.toString().replace(/\s+/g, "");
  return source === "()=>{}" || source === "()=>undefined" || source === "()=>{returnundefined;}" || source === "function(){}";
}

function assertNoEmptyCallbacks(value: unknown, path: string, seen = new WeakSet<object>()) {
  if (emptyFunction(value)) {
    throw new Error(`空回调：${path}`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoEmptyCallbacks(item, `${path}[${index}]`, seen));
    return;
  }
  if (!value || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  if ((value as { $$typeof?: unknown }).$$typeof) {
    assertNoEmptyCallbacks((value as ReactElement).props, `${path}.props`, seen);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    assertNoEmptyCallbacks(nested, `${path}.${key}`, seen);
  }
}

function componentNames(): string[] {
  return BUILTIN_MANIFEST.components.map((item) => item.name).sort();
}

const CONTROLLED_BUSINESS_PREVIEWS = [
  "FileList",
  "ClipboardItemCard",
  "ClipboardGroupCard",
  "WorkspaceNavigation",
  "Toast",
  "WorkbenchThemeMenu",
  "ShelfPanel",
  "FilePaneMenu",
];

describe("Preview Scenario 完整性", () => {
  it("公共与受控业务组件按稳定 ID 唯一登记，名称仅作显示", () => {
    const entries = Object.values(PREVIEW_REGISTRY);
    const expected = componentNames().length + CONTROLLED_BUSINESS_PREVIEWS.length;
    expect(entries).toHaveLength(expected);
    expect(new Set(entries.map((entry) => entry.componentId)).size).toBe(expected);
    expect(new Set(entries.map((entry) => entry.name)).size).toBe(expected);
    for (const entry of entries) {
      expect(PREVIEW_REGISTRY[entry.componentId], entry.name).toBe(entry);
    }
    const names = new Set(entries.map((entry) => entry.name));
    for (const name of [...componentNames(), ...CONTROLLED_BUSINESS_PREVIEWS]) {
      expect(names.has(name), name).toBe(true);
    }
  });

  it("每个组件声明 interaction，且至少有两个场景", () => {
    for (const entry of Object.values(PREVIEW_REGISTRY)) {
      expect(["interactive", "display-only"]).toContain(entry.interaction);
      expect(entry.scenarios.length, entry.name).toBeGreaterThanOrEqual(2);
      expect(entry.playground, entry.name).toBeTypeOf("boolean");
    }
  });

  it("每个 interactive 组件至少有一个带可验证交互的场景", () => {
    for (const entry of Object.values(PREVIEW_REGISTRY)) {
      if (entry.interaction !== "interactive") continue;
      const interactiveScenarios = entry.scenarios.filter(
        (scenario) => scenario.expectedInteractions.length > 0 && scenario.mode !== "display",
      );
      expect(interactiveScenarios.length, entry.name).toBeGreaterThan(0);
      for (const scenario of interactiveScenarios) {
        for (const interaction of scenario.expectedInteractions) {
          expect(interaction.observable.length, `${entry.name}/${scenario.scenarioId}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("组件内 scenarioId 唯一，字段完整", () => {
    for (const entry of Object.values(PREVIEW_REGISTRY)) {
      const ids = new Set<string>();
      for (const scenario of entry.scenarios) {
        expect(ids.has(scenario.scenarioId), `${entry.name}/${scenario.scenarioId}`).toBe(false);
        ids.add(scenario.scenarioId);
        expect(scenario.title.trim().length, `${entry.name}/${scenario.scenarioId}`).toBeGreaterThan(0);
        expect(scenario.description.trim().length, `${entry.name}/${scenario.scenarioId}`).toBeGreaterThan(0);
        expect(["interactive", "display", "runtime"]).toContain(scenario.mode);
        expect(Array.isArray(scenario.contextRequirements)).toBe(true);
        expect(Array.isArray(scenario.expectedInteractions)).toBe(true);
        expect(scenario.initialProps).toBeTypeOf("object");
      }
    }
  });

  it("所有场景夹具没有空回调冒充交互", () => {
    for (const entry of Object.values(PREVIEW_REGISTRY)) {
      for (const scenario of entry.scenarios) {
        assertNoEmptyCallbacks(scenario.initialProps, `${entry.name}/${scenario.scenarioId}`);
      }
    }
  });

  it("所有组件加载的是真实模块（default 为组件函数）", async () => {
    for (const entry of Object.values(PREVIEW_REGISTRY)) {
      const module = await entry.load();
      expect(typeof module.default, entry.name).toBe("function");
    }
  }, 30000);

  it("场景 initialProps 都是纯数据或受信 ReactNode，不包含 JS 源码字符串", () => {
    for (const entry of Object.values(PREVIEW_REGISTRY)) {
      for (const scenario of entry.scenarios) {
        walkStrings(scenario.initialProps, `${entry.name}/${scenario.scenarioId}`);
      }
    }
  });

  it("Playground 默认值来自真实组件定义，场景初始值可覆盖", () => {
    const dialog = BUILTIN_MANIFEST.components.find((item) => item.name === "Dialog");
    const agent = BUILTIN_MANIFEST.components.find((item) => item.name === "AgentIcon");
    expect(dialog).toBeTruthy();
    expect(agent).toBeTruthy();
    const dialogEntry = Object.values(PREVIEW_REGISTRY).find((entry) => entry.name === "Dialog")!;
    const agentEntry = Object.values(PREVIEW_REGISTRY).find((entry) => entry.name === "AgentIcon")!;
    const dialogScenario = dialogEntry.scenarios.find((item) => item.scenarioId === "closed")!;
    const dialogDefaults = defaultEditableValues(dialog!, dialogScenario.initialProps);
    expect(dialogDefaults.size).toBe("md");
    expect(dialogDefaults.dismissOnScrim).toBe(true);

    const agentScenario = agentEntry.scenarios[0];
    const agentInitial = initialEditableValues(agent!, agentScenario.initialProps);
    expect(agentInitial.size).toBe(16);
    const agentDefaults = defaultEditableValues(agent!, agentScenario.initialProps);
    expect(agentDefaults.size).toBe(18);
  });
});

function walkStrings(value: unknown, path: string, depth = 0) {
  if (depth > 8) return;
  if (typeof value === "string") {
    expect(value.includes("eval("), `${path} 不应包含 eval`).toBe(false);
    expect(value.includes("new Function"), `${path} 不应包含 new Function`).toBe(false);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkStrings(item, `${path}[${index}]`, depth + 1));
    return;
  }
  if (!value || typeof value !== "object") return;
  if ((value as { $$typeof?: unknown }).$$typeof) {
    walkStrings((value as ReactElement).props, `${path}.props`, depth + 1);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    walkStrings(nested, `${path}.${key}`, depth + 1);
  }
}

/** 供类型检查：确保场景类型字段不会被随意改名。 */
const _scenarioContract: keyof PreviewScenario = "scenarioId";
void _scenarioContract;
