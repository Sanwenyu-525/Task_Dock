//! 工作台顶栏的「透视」按钮（2026-12）。
//!
//! 归属：功能工具组（明暗 / 视觉主题 / 置顶 / 透视）的最后一项，紧邻窗口控制组。
//!
//! 交互契约：
//! - **主段单击 = 开 / 关透视**：开启后整个工作台窗口内容按当前档位半透明，
//!   置顶挡住 IDE / 浏览器时能直接看到下层界面；再点一次恢复不透明。
//! - **右段箭头 = 档位菜单**：轻 / 中 / 深三档单选 + 「恢复不透明」。选档即生效，
//!   等于一次真机预览——三档差别在同一个窗口上看，而不是靠描述猜。
//! - 状态以设置真值为准（`workbench_see_through_enabled` / `..._level`），
//!   激活态走 `.wb-icon-btn.is-on`（accent 底 + accent 图标），不只靠 tooltip；
//! - 窄窗口（<900 DIP）整组外观工具收进「更多工具」菜单（`WorkbenchToolbarMore`），
//!   那里复用同一份 `useSeeThroughMenuItems`，不存在第二套写入管道；
//! - 写库失败由 hook 用 Toast 报真实原因，按钮不把失败留在激活态上；
//! - 非 Tauri / 预览环境没有真实窗口：本功能只改 DOM 属性与设置，不依赖窗口 API，
//!   因此预览里也能看到真实效果（这正是"先看效果再定档"的实现方式）。
import { Ghost, ChevronDown } from "lucide-react";
import { DropdownMenu } from "../components/ui";
import { useLocale } from "../hooks/useLocale";
import { useSeeThroughMenuItems } from "./workbenchTitlebarItems";

export default function WorkbenchSeeThroughButton() {
  const { t } = useLocale();
  const { items, enabled, label, toggle } = useSeeThroughMenuItems();

  return (
    <div className="wb-see-through">
      <button
        type="button"
        className={`wb-icon-btn wb-see-through-btn${enabled ? " is-on" : ""}`}
        aria-label={label}
        aria-pressed={enabled}
        data-tip={label}
        data-tauri-drag-region="false"
        onClick={() => void toggle()}
      >
        {/* 与置顶同一图标语义：未开启空心、开启实心，只换填充不换形状。 */}
        <Ghost size={14} aria-hidden="true" fill={enabled ? "currentColor" : "none"} />
      </button>
      <DropdownMenu
        items={items}
        menuLabel={t("workbench.seeThrough.menu")}
        placement="bottom-end"
        trigger={({ ref, expanded, onClick, onKeyDown }) => (
          <button
            ref={ref}
            type="button"
            className="wb-icon-btn wb-see-through-caret"
            aria-label={t("workbench.seeThrough.menu")}
            aria-haspopup="menu"
            aria-expanded={expanded}
            data-tip={t("workbench.seeThrough.menu")}
            data-tauri-drag-region="false"
            onClick={onClick}
            onKeyDown={onKeyDown}
          >
            <ChevronDown size={9} aria-hidden="true" />
          </button>
        )}
      />
    </div>
  );
}