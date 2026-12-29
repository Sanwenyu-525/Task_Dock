import { useEffect, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import type { SettingsLayoutMode } from "../../hooks/useSettingsResponsiveLayout";
import {
  SETTINGS_CATEGORIES,
  firstSectionOf,
  sectionsForCategory,
  settingsCategory,
  settingsSectionMeta,
  type SettingsCategoryId,
} from "../../lib/settingsCategories";
import type { SettingsSectionId } from "../../lib/settingsSections";
import { ExpandableSideNavigation, Select } from "../ui";

/** 分类展开状态持久化（纯本地 UI 偏好；损坏/未知分类安全忽略）。 */
const NAV_EXPAND_STORAGE_KEY = "taskdock.settings.navexpand.v1";
const NAV_EXPAND_STORAGE_VERSION = 1;

function readNavExpandedCategories(): Set<SettingsCategoryId> {
  const expanded = new Set<SettingsCategoryId>(SETTINGS_CATEGORIES.map((c) => c.id));
  try {
    const raw = localStorage.getItem(NAV_EXPAND_STORAGE_KEY);
    if (!raw) return expanded;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as { version?: unknown }).version !== NAV_EXPAND_STORAGE_VERSION
    ) {
      return expanded;
    }
    const list = (parsed as { expanded?: unknown }).expanded;
    if (!Array.isArray(list)) return expanded;
    // 全部收起是合法状态：空数组表示用户明确收起了所有分类。
    const valid = new Set<SettingsCategoryId>();
    for (const id of list) {
      if (settingsCategory(id as SettingsCategoryId)) valid.add(id as SettingsCategoryId);
    }
    return valid;
  } catch {
    return expanded;
  }
}

function persistNavExpandedCategories(expanded: Set<SettingsCategoryId>): void {
  try {
    localStorage.setItem(
      NAV_EXPAND_STORAGE_KEY,
      JSON.stringify({
        version: NAV_EXPAND_STORAGE_VERSION,
        expanded: [...expanded],
      }),
    );
  } catch {
    // 存储不可用：只失去下次启动的记忆。
  }
}

/** 页面项的 DOM id（测试与「当前项滚入可视区」共用）。 */
export function navItemElementId(section: SettingsSectionId): string {
  return `settings-nav-item-${section}`;
}

interface SettingsNavigationProps {
  activeSection: SettingsSectionId;
  onSelectSection: (section: SettingsSectionId) => void;
  layoutMode: SettingsLayoutMode;
}

export default function SettingsNavigation({
  activeSection,
  onSelectSection,
  layoutMode,
}: SettingsNavigationProps) {
  const { t } = useLocale();
  const [expandedCategories, setExpandedCategories] = useState<Set<SettingsCategoryId>>(
    () => readNavExpandedCategories(),
  );
  const activeCategory = settingsSectionMeta(activeSection)?.category ?? SETTINGS_CATEGORIES[0].id;
  // 外部搜索 / 定位切换到新页面时自动展开，允许用户随后手动收起。
  useEffect(() => {
    setExpandedCategories((prev) =>
      prev.has(activeCategory) ? prev : new Set([...prev, activeCategory]),
    );
  }, [activeCategory, activeSection]);

  useEffect(() => persistNavExpandedCategories(expandedCategories), [expandedCategories]);

  function changeCategoryExpansion(category: SettingsCategoryId, expanded: boolean) {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (expanded) next.add(category);
      else next.delete(category);
      return next;
    });
    // 保留设置中心约定：重新展开非当前分类时顺带进入第一个页面。
    if (expanded && category !== activeCategory) onSelectSection(firstSectionOf(category));
  }

  // ── 窄容器紧凑条 ──────────────────────────────────────────────────────
  if (layoutMode === "narrow") {
    const pages = sectionsForCategory(activeCategory);
    return (
      <nav className="settings-nav is-compact" aria-label={t("settings.category.aria")}>
        <Select
          size="sm"
          className="settings-nav-category-select"
          ariaLabel={t("settings.nav.selectCategory")}
          value={activeCategory}
          align="start"
          options={SETTINGS_CATEGORIES.map((category) => ({
            value: category.id,
            label: t(category.labelKey),
          }))}
          onChange={(id) => onSelectSection(firstSectionOf(id as SettingsCategoryId))}
        />
        <div className="settings-nav-chips ui-horizontal-tabs" role="group" aria-label={t("settings.category.aria")}>
          {pages.map((section) => {
            const active = section.id === activeSection;
            return (
              <button
                key={section.id}
                type="button"
                id={navItemElementId(section.id)}
                className={`settings-nav-chip${active ? " is-active" : ""}`}
                data-nav-item
                aria-current={active ? "true" : undefined}
                onClick={() => onSelectSection(section.id)}
              >
                <span className="ui-horizontal-tab-label">{t(section.labelKey)}</span>
              </button>
            );
          })}
        </div>
      </nav>
    );
  }

  return (
    <ExpandableSideNavigation
      className="settings-nav"
      idPrefix="settings-nav"
      aria-label={t("settings.category.aria")}
      groups={SETTINGS_CATEGORIES.map((category) => ({
        id: category.id,
        label: t(category.labelKey),
        icon: category.icon,
        items: sectionsForCategory(category.id).map((section) => ({
          id: section.id,
          label: t(section.labelKey),
        })),
      }))}
      activeId={activeSection}
      expandedIds={expandedCategories}
      onExpandedChange={changeCategoryExpansion}
      onSelect={onSelectSection}
      selectOnFocusMove
    />
  );
}
