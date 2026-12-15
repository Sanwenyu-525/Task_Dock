//! 工作台「透视」：档位表、DOM 挂点与写入管道（唯一真源）。
//!
//! 产品契约（2026-12-14 二审）：
//! - 目标只有两个，且必须同时成立：**看清被遮挡的界面** + **看清本窗口内容**。
//!   所以不做「整窗 opacity」（那会把文字一起压淡，两头都不清楚），只降
//!   「面」的 alpha：窗口底 / 卡片面 / 悬停面按档位半透明，文字、图标、描边
//!   始终 100% 不透明。与主窗口「清透」预设同一材质逻辑。
//! - 只有三档：`soft` / `medium` / `deep`，对应「窗口底 alpha + 卡片面 alpha」。
//!   Rust 侧 `normalized_workbench_see_through_level` 是同一枚举，未知值回退 medium。
//! - 状态只存在设置里（`workbench_see_through_enabled` / `workbench_see_through_level`），
//!   组件不维护第二份本地状态：顶栏按与「更多工具」菜单读同一份，永不打架。
//! - DOM 挂点写在 `html[data-see-through="true"]` + 内联 `--wb-see-through-app` /
//!   `--wb-see-through-card`，与 `data-theme` / `data-window-maximized` 同一层
//!   （`windowFrame.ts` 已有先例）。视觉规则只在 `workbench.css` 里，JS 不写颜色。
//! - 写库失败用工作台 Toast 报真实原因，并以设置真值收尾——失败的切换不留在界面上。
//! - 同时把状态镜像到 localStorage（`taskdock.see-through`）：`workspaceEntry` 首帧
//!   按提示先打属性，避免重开窗口时先闪一下不透明（与 `taskdock.boot-theme` 同法）。

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "../hooks/useLocale";
import { errorMessage } from "../lib/errors";
import { applySeeThroughBackdrop } from "../lib/bridge/system";
import type { Settings } from "../lib/contracts/models/settings";
import { useSettingsStore } from "../store/useSettingsStore";
import { useUiStore } from "../store/useUiStore";

export type SeeThroughLevel = "soft" | "medium" | "deep";

export const DEFAULT_SEE_THROUGH_LEVEL: SeeThroughLevel = "medium";

/**
 * 档位文案键（字面量联合，保证 `t()` 的键名静态可校验；
 * 写成 `string` 会被 `t()` 的键类型拒绝）。
 */
export type SeeThroughLevelLabelKey =
  | "workbench.seeThrough.soft"
  | "workbench.seeThrough.medium"
  | "workbench.seeThrough.deep";

/**
 * 档位表：顺序即菜单顺序（从轻到深）。
 *
 * 数值对应「原生磨砂生效」时的口径（`data-see-through-blur="true"`，只在窗口
 * 最大化时挂，见 Rust `apply_see_through_backdrop`）；没有原生模糊时 CSS 会自动
 * 切到更实的兜底档（+0.10 左右）。这里只做菜单色点与诊断，视觉规则以
 * `workbench.css` 为准，两边由 `seeThrough.styles.test.ts` 对齐。
 */
export const SEE_THROUGH_LEVELS: ReadonlyArray<{
  id: SeeThroughLevel;
  app: number;
  card: number;
  labelKey: SeeThroughLevelLabelKey;
}> = [
  { id: "soft", app: 0.4, card: 0.93, labelKey: "workbench.seeThrough.soft" },
  { id: "medium", app: 0.28, card: 0.89, labelKey: "workbench.seeThrough.medium" },
  { id: "deep", app: 0.16, card: 0.84, labelKey: "workbench.seeThrough.deep" },
];

/** 读侧归一化：损坏/未知取值回退 medium（与 Rust 同一规则，菜单不出现「无选中项」）。 */
export function resolveSeeThroughLevel(value: unknown): SeeThroughLevel {
  return SEE_THROUGH_LEVELS.some((level) => level.id === value)
    ? (value as SeeThroughLevel)
    : DEFAULT_SEE_THROUGH_LEVEL;
}

/** 档位对应的两个表面 alpha（缺省回退 medium，绝不给 NaN）。 */
export function seeThroughSurfaceAlpha(level: SeeThroughLevel): { app: number; card: number } {
  const item = SEE_THROUGH_LEVELS.find((entry) => entry.id === level) ?? SEE_THROUGH_LEVELS[1];
  return { app: item.app, card: item.card };
}

/** localStorage 首帧提示键（只放布尔 + 档位，不含任何业务数据）。 */
export const SEE_THROUGH_HINT_KEY = "taskdock.see-through";

export interface SeeThroughHint {
  enabled: boolean;
  level: SeeThroughLevel;
}

/** 读取首帧提示；存储被拒/内容损坏一律返回 null（按关闭处理）。 */
export function readSeeThroughHint(): SeeThroughHint | null {
  try {
    const raw = localStorage.getItem(SEE_THROUGH_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { enabled?: unknown; level?: unknown } | null;
    if (!parsed || typeof parsed !== "object") return null;
    return { enabled: parsed.enabled === true, level: resolveSeeThroughLevel(parsed.level) };
  } catch {
    return null;
  }
}

/** 写入首帧提示；存储不可用（隐私模式/配额）时静默放弃，不影响主流程。 */
export function writeSeeThroughHint(hint: SeeThroughHint): void {
  try {
    localStorage.setItem(SEE_THROUGH_HINT_KEY, JSON.stringify(hint));
  } catch {
    // 首帧提示只是防闪烁，写不进去不该抛错。
  }
}

/**
 * 唯一 DOM 写入点：开启时打属性（档位 + 模糊状态未知），关闭时清干净。
 * 幂等，可在启动早期（React 挂载前）与运行期各调用一次。
 *
 * 注意：alpha 数值由 CSS 按「档位 × 是否原生模糊」给出，JS 不再写内联变量——
 * 模糊是否可用要等原生调用返回，内联值会把 CSS 那套兜底顶掉。
 */
export function applySeeThroughToDocument(enabled: boolean, level: SeeThroughLevel): void {
  const root = document.documentElement;
  if (enabled) {
    root.setAttribute("data-see-through", "true");
    root.setAttribute("data-see-through-level", level);
  } else {
    root.removeAttribute("data-see-through");
    root.removeAttribute("data-see-through-level");
    root.removeAttribute("data-see-through-blur");
  }
}

/** 监听窗口最大化状态（`windowFrame` 写在 `html[data-window-maximized]`）。 */
function useWindowMaximized(): boolean {
  const [maximized, setMaximized] = useState(
    () => document.documentElement.dataset.windowMaximized === "true",
  );
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setMaximized(root.dataset.windowMaximized === "true");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-window-maximized"] });
    return () => observer.disconnect();
  }, []);
  return maximized;
}

/**
 * 状态订阅 + DOM 同步 + 原生背景磨砂：只在 `WorkbenchShell` 顶层挂一次。
 *
 * 设置未到达（`settings === null`）时不写 localStorage 提示，
 * 否则会把「默认关闭」当成用户选择、下次启动反而闪一下。
 *
 * 原生磨砂只在**最大化**时挂（非最大化时 DWM 会越过圆角画方形模糊，见 Rust 侧注释）；
 * 挂载失败或不可用时 `data-see-through-blur="false"`，CSS 自动切到「把面做实」的兜底档。
 */
export function useSeeThroughDocument(): void {
  const settings = useSettingsStore((s) => s.settings);
  const enabled = settings?.workbench_see_through_enabled === true;
  const level = resolveSeeThroughLevel(settings?.workbench_see_through_level);
  const maximized = useWindowMaximized();

  useEffect(() => {
    applySeeThroughToDocument(enabled, level);
    if (settings !== null) writeSeeThroughHint({ enabled, level });
  }, [enabled, level, settings]);

  // 原生背景磨砂：开关/档位/最大化状态任一变化都重新下发；关掉时一律清理。
  useEffect(() => {
    if (!enabled) {
      applySeeThroughBackdrop(false, resolvedTheme());
      document.documentElement.setAttribute("data-see-through-blur", "false");
      return;
    }
    // 先按「不可用」渲染，拿到原生结果再升级——宁可慢半拍，也不让裸文字先透上来。
    document.documentElement.setAttribute("data-see-through-blur", "false");
    if (!maximized) {
      applySeeThroughBackdrop(false, resolvedTheme());
      return;
    }
    let disposed = false;
    void applySeeThroughBackdrop(true, resolvedTheme()).then((applied) => {
      if (disposed) return;
      document.documentElement.setAttribute(
        "data-see-through-blur",
        applied ? "true" : "false",
      );
    });
    return () => {
      disposed = true;
    };
  }, [enabled, level, maximized]);

  // 页面级卸载（窗口关闭/热更新）时把属性与原生层都清掉，避免状态残留到重建的文档。
  useEffect(
    () => () => {
      applySeeThroughToDocument(false, DEFAULT_SEE_THROUGH_LEVEL);
      applySeeThroughBackdrop(false, resolvedTheme());
    },
    [],
  );
}

/** 当前生效的明暗（`data-theme` 由设置 store 解析后写死为 light/dark）。 */
function resolvedTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export interface WorkbenchSeeThroughState {
  enabled: boolean;
  level: SeeThroughLevel;
  /** 当前档位的窗口底 / 卡片面 alpha（只给诊断与测试用，视觉规则在 CSS）。 */
  surfaceAlpha: { app: number; card: number };
  busy: boolean;
  /** 开关按钮的可访问名称（随状态变化：开启透视 / 退出透视）。 */
  label: string;
  toggle: () => Promise<void>;
  selectLevel: (level: SeeThroughLevel) => Promise<void>;
}

/**
 * 透视读写：内联按钮与「更多工具」菜单共用这一份，不复制第二套写入管道。
 * 选择某一档时同时把开关打开——用户在菜单里挑档位就是「要看透视」的意思。
 */
export function useWorkbenchSeeThrough(): WorkbenchSeeThroughState {
  const { t } = useLocale();
  const enabled = useSettingsStore((s) => s.settings?.workbench_see_through_enabled === true);
  const level = resolveSeeThroughLevel(
    useSettingsStore((s) => s.settings?.workbench_see_through_level),
  );
  const update = useSettingsStore((s) => s.update);
  const [busy, setBusy] = useState(false);

  const write = useCallback(
    async (patch: Partial<Settings>) => {
      if (busy) return;
      setBusy(true);
      try {
        await update(patch);
      } catch (error: unknown) {
        useUiStore.getState().showToast(
          t("workbench.seeThrough.failed", { error: errorMessage(error) }),
          { kind: "error", code: "workbench.seeThrough.failed" },
        );
      } finally {
        setBusy(false);
      }
    },
    [busy, t, update],
  );

  const toggle = useCallback(
    () => write({ workbench_see_through_enabled: !enabled }),
    [enabled, write],
  );

  const selectLevel = useCallback(
    (next: SeeThroughLevel) =>
      write({ workbench_see_through_level: next, workbench_see_through_enabled: true }),
    [write],
  );

  return {
    enabled,
    level,
    surfaceAlpha: seeThroughSurfaceAlpha(level),
    busy,
    label: t(enabled ? "workbench.seeThrough.turnOff" : "workbench.seeThrough.turnOn"),
    toggle,
    selectLevel,
  };
}