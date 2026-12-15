//! 工作台自绘标题栏「外观工具」的菜单项构造（2026-11-16）。
//!
//! 为什么单独抽出来：顶栏窄窗要把「明暗 / 视觉主题 / 置顶」收纳进一个「更多」
//! 菜单，但外观设置只能有一条写入管道。这里把菜单项（含写库、失败提示、当前值
//! 勾选）收敛成 hook，`WorkbenchThemeMenu` / `WorkbenchPresetMenu` 与
//! `WorkbenchToolbarMore` 共用同一份，避免复制第二套 theme/preset 逻辑。
//!
//! 契约不变：写库仍走 `useSettingsStore.update`，失败仍用工作台自己的 Toast
//! 报出真实原因（不静默、不吞异常）。

import { EyeOff, Monitor, Moon, Palette, Sun } from "lucide-react";
import type { DropdownMenuItem } from "../components/ui";
import { useLocale } from "../hooks/useLocale";
import { PRESET_LABELS, VISUAL_PRESETS, resolveVisualPreset } from "../lib/theme";
import { errorMessage } from "../lib/errors";
import { useSettingsStore } from "../store/useSettingsStore";
import { useUiStore } from "../store/useUiStore";
import {
  SEE_THROUGH_LEVELS,
  useWorkbenchSeeThrough,
  type SeeThroughLevel,
} from "./useWorkbenchSeeThrough";

/** 与主窗口标题栏、右键菜单同一组取值与顺序（`id` 即 `settings.theme`）。 */
export const THEME_OPTIONS = [
  { id: "light", icon: Sun, labelKey: "settings.appearance.theme.light" },
  { id: "dark", icon: Moon, labelKey: "settings.appearance.theme.dark" },
  { id: "system", icon: Monitor, labelKey: "settings.appearance.theme.system" },
] as const;

export function useThemeMenuItems(): {
  items: DropdownMenuItem[];
  currentId: string;
  currentLabel: string;
  CurrentIcon: typeof Sun;
} {
  const { t } = useLocale();
  const theme = useSettingsStore((s) => s.settings?.theme ?? "system");
  const update = useSettingsStore((s) => s.update);

  // 损坏 / 未知取值不能让菜单显示「无选中项」：落回跟随系统（与主窗口同一兜底）。
  const current = THEME_OPTIONS.find((item) => item.id === theme) ?? THEME_OPTIONS[2];

  const items: DropdownMenuItem[] = THEME_OPTIONS.map((item) => ({
    key: item.id,
    label: t(item.labelKey),
    icon: <item.icon size={14} aria-hidden="true" />,
    radio: true,
    checked: current.id === item.id,
    onSelect: () => {
      void update({ theme: item.id }).catch((error: unknown) => {
        useUiStore
          .getState()
          .showToast(t("workbench.themeFailed", { error: errorMessage(error) }), {
            kind: "error",
            code: "workbench.themeFailed",
          });
      });
    },
  }));

  return {
    items,
    currentId: current.id,
    currentLabel: t(current.labelKey),
    CurrentIcon: current.icon,
  };
}

export function usePresetMenuItems(): {
  items: DropdownMenuItem[];
  currentId: string;
  currentName: string;
} {
  const { t } = useLocale();
  const preset = resolveVisualPreset(useSettingsStore((s) => s.settings?.visual_preset));
  const update = useSettingsStore((s) => s.update);

  // 与主窗口标题栏同一组选项、同一文案与色卡（`preset-swatch swatch-*`），
  // 顺序即设置页顺序；checked 只认当前值，未知值已由 resolveVisualPreset 兜底。
  const items: DropdownMenuItem[] = VISUAL_PRESETS.map((id) => ({
    key: id,
    label: PRESET_LABELS[id].name,
    description: PRESET_LABELS[id].tagline,
    icon: <span className={`preset-swatch swatch-${id}`} aria-hidden="true" />,
    radio: true,
    checked: preset === id,
    onSelect: () => {
      void update({ visual_preset: id }).catch((error: unknown) => {
        useUiStore
          .getState()
          .showToast(t("workbench.presetFailed", { error: errorMessage(error) }), {
            kind: "error",
            code: "workbench.presetFailed",
          });
      });
    },
  }));

  return {
    items,
    currentId: preset,
    currentName: PRESET_LABELS[preset].name,
  };
}

/** 视觉主题的表意图标（与 `WorkbenchPresetMenu` 触发器一致）。 */
export const PRESET_ICON = Palette;

/**
 * 透视菜单项（2026-12）：三档单选 + 「恢复不透明」。
 *
 * 与置顶按钮同一归属（顶栏功能工具组），内联触发器与「更多工具」菜单共用本
 * hook 的菜单项，不复制第二套写入管道；档位色点用 `opacity` 直观示意该档
 * 有多透——用户在菜单里就能看出三档差别，不必先点击再回退。
 */
export function useSeeThroughMenuItems(options?: { withOff?: boolean }): {
  items: DropdownMenuItem[];
  enabled: boolean;
  level: SeeThroughLevel;
  label: string;
  toggle: () => Promise<void>;
} {
  const { t } = useLocale();
  const seeThrough = useWorkbenchSeeThrough();
  // 「更多工具」把开/关做成顶层项，子菜单里只留三档，避免同一个动作出现两次。
  const withOff = options?.withOff !== false;

  const items: DropdownMenuItem[] = SEE_THROUGH_LEVELS.map((option) => ({
    key: `see-through-${option.id}`,
    label: t(option.labelKey),
    icon: (
      <span
        className="see-through-swatch"
        // 点的实心程度 = 该档「卡片面」的实心程度：越深越透，菜单里一眼可比。
        style={{ opacity: option.card }}
        aria-hidden="true"
      />
    ),
    radio: true as const,
    checked: seeThrough.enabled && seeThrough.level === option.id,
    onSelect: () => {
      void seeThrough.selectLevel(option.id);
    },
  }));

  if (withOff) {
    items.push(
      { key: "see-through-separator", separator: true as const },
      {
        key: "see-through-off",
        label: t("workbench.seeThrough.off"),
        icon: <EyeOff size={14} aria-hidden="true" />,
        disabled: !seeThrough.enabled,
        onSelect: () => {
          if (seeThrough.enabled) void seeThrough.toggle();
        },
      },
    );
  }

  return {
    items,
    enabled: seeThrough.enabled,
    level: seeThrough.level,
    label: seeThrough.label,
    toggle: seeThrough.toggle,
  };
}
