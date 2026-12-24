//! 胶囊面板的通用外壳与基元（**纯展示**，不含业务逻辑）。
//!
//! 六个面板（任务 / Agent / 剪贴板 / 收集箱 / 应用 / 规划中心）共用同一套标题、摘要、分段筛选、
//! 空状态与底栏，避免出现五套圆角、边框、间距。样式全部落在 `styles.css`
//! 的 `cap-*` 类上，组件这里只做结构，不内联颜色。
//!
//! 设计口径（2026-12-14 精修，见 `docs/ui-themes/25-capsule-panel-ui-spec.md`）：
//! - 标题 18px / 说明 11px，右侧 32px 玻璃图标按钮；
//! - 分段筛选是内凹容器 + 白色凸起药丸（唯一的「多选一」语言）；
//! - 「一格一实体」用 14px 卡片，长列表用扁平行 + 1px 发丝线。

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { useDragRegion } from "../../lib/dragCursorSession";
import { useLocale } from "../../hooks/useLocale";
import { usePanelClose } from "./panelClose";
import { usePanelSearch } from "./panelSearch";
import { SegScrollRail } from "./SegScrollRail";

/**
 * 面板标题（五个工具面板共用）。
 *
 * 标题区域同时是**窗口拖拽热区**：胶囊与工具面板在同一个原生窗口里，
 * 从标题背景或标题文字起拖 = 拖动整个窗口（轨道与面板因此天然保持相对位置，
 * 不需要任何 CSS transform 跟随，也不引入第二套定位引擎）。
 *
 * 命中范围按 Tauri 的语义精确划分：`data-tauri-drag-region` **只对事件 target
 * 自身生效**，不会向下传给子元素。所以只有背景（`<header>`）与两段文字挂这个属性；
 * 右侧 `actions` 里的返回/刷新/新建/筛选/搜索等控件不挂，永不误触发拖动。
 * `sub` 允许传入按钮（例如重试入口），因此文字容器只作为背景命中，不吞掉子按钮。
 *
 * 关闭按钮（`X`）永远在最右侧、且**不带** drag-region：点击它只收起面板，
 * 绝不会被当成窗口拖拽手柄。它由 `PanelCloseProvider` 提供动作，脱离胶囊时
 *（无 provider）不渲染，避免影响其他复用场景。
 */
/**
 * 统一的右上角关闭按钮（一级面板标题与本面板的二级页面共用）。
 *
 * - 只在 `PanelCloseProvider` 作用域内渲染；脱离胶囊（单测 / 其他复用）时返回 null。
 * - 按钮与其内部 `svg` 都不带 `data-tauri-drag-region`：点击只收起面板，
 *   不会被当成窗口拖拽手柄。
 * - `label` 由调用方给出面板名，读屏与自动化都能区分是哪一个面板的关闭入口。
 */
export function PanelCloseButton({ label }: { label?: string }) {
  const { t } = useLocale();
  const onClose = usePanelClose();
  if (!onClose) return null;
  const resolvedLabel = label ?? t("capsule.panel.close");
  return (
    <button
      type="button"
      className="cap-close"
      aria-label={resolvedLabel}
      // 关闭按钮在面板**右上角**：气泡朝下会横向溢出面板右边界（面板 340 宽，
      // 气泡按锚点居中后有 ~47px 落在面板外），被 `SetWindowRgn` 裁掉一截；
      // 朝左则整体落在面板可见区内，垂直/水平停靠都成立。
      data-tip-placement="left"
      onClick={() => onClose()}
    >
      <X size={15} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}

export function PanelHead({
  title,
  sub,
  actions,
  back,
  layout = "stack",
}: {
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  /**
   * 二级视图的返回按钮：渲染在标题左侧（左上角），与剪贴板二级页
   * （`ClipboardLiteShell`）的返回位置一致；右上角 `actions` 留给刷新/关闭等本页操作。
   * 传了它就相当于声明「这是从上一级进来的子页」。
   */
  back?: ReactNode;
  /**
   * `stack`（默认）：标题在上、说明在下，六个面板既有结构不变；
   * `inline`：说明移到标题右侧同一行，用于标题区需要压缩高度、且说明只是
   * 一句话补充的面板（当前只有应用面板）。窄窗下说明省略，不挤压标题。
   */
  layout?: "stack" | "inline";
}) {
  const headRef = useDragRegion<HTMLElement>();
  const { t } = useLocale();
  const onClose = usePanelClose();
  const panelSearch = usePanelSearch();
  // 全局搜索入口只在胶囊内、一级面板头部出现：二级视图（带返回）已有自己的层级，
  // 搜索视图自身（active）不再重复显示入口。
  const showSearch = !!panelSearch && !panelSearch.active && !back;

  return (
    <header
      ref={headRef}
      className={`cap-head ui-drag-surface ui-drag-session${back ? " has-back" : ""}`}
      data-tauri-drag-region
    >
      {back ? <div className="cap-head-back">{back}</div> : null}
      <div
        className={`cap-head-text ui-drag-surface${layout === "inline" ? " cap-head-text--inline" : ""}`}
        data-tauri-drag-region
      >
        <span className="cap-title" data-tauri-drag-region>
          {title}
        </span>
        {sub ? (
          <span className="cap-sub" data-tauri-drag-region>
            {sub}
          </span>
        ) : null}
      </div>
      {actions || onClose || showSearch ? (
        <div className="cap-actions">
          {showSearch ? (
            <button
              type="button"
              className="cap-iconbtn"
              data-cap-search-trigger="true"
              aria-label={t("capsule.search.openAria")}
              data-tip={t("capsule.search.openTip")}
              data-tip-placement="bottom"
              onClick={panelSearch!.open}
            >
              <Search size={15} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
          {actions}
          <PanelCloseButton label={t("capsule.panel.closeTitle", { title })} />
        </div>
      ) : null}
    </header>
  );
}

export interface SegOption<T extends string> {
  value: T;
  label: string;
  /**
   * 可选计数徽标（如任务分段的待办/今日/逾期/今日完成）：仅作视觉数字，
   * `aria-hidden` 不进入可访问名称，读屏仍读纯分段名；数据未加载时不传。
   */
  count?: number;
}

/**
 * 分段筛选（唯一的「多选一」视觉语言）。
 *
 * `role="tablist"` + `aria-selected` 让读屏能读出当前筛选；视觉上只用白色药丸
 * 表达选中（不加粗边框，避免「四个按钮四个框」）。
 *
 * 传入 `idPrefix` 时按 ARIA 的 Tabs 模式补齐 `id` / `aria-controls` 与 roving
 * tabindex（←/→/Home/End 移动焦点并切换），供真正的「切换子页」场景使用
 * （收集箱的快速收集 / 文件）。只做筛选时不需要传，保持默认行为不变。
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  idPrefix,
  panelId,
  className,
}: {
  label: string;
  options: readonly SegOption<T>[];
  value: T;
  onChange: (v: T) => void;
  /** 提供后启用 Tabs 模式：生成 `${idPrefix}-tab-${value}` 与 roving tabindex */
  idPrefix?: string;
  /** 与 tabs 关联的面板 id（`aria-controls`）；调用方负责给面板加 aria-labelledby */
  panelId?: string;
  /** 附加类名（例如任务面板 8 段需要横向滚动：`cap-seg--scroll`） */
  className?: string;
}) {
  const tabId = (v: T) => (idPrefix ? `${idPrefix}-tab-${v}` : undefined);
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // 横向滚动变体（`cap-seg--scroll`）在分段盒下方配一条细滚动条（原生滚动条按
  // 契约隐藏）：位置/宽度跟随 scrollLeft，可拖可点，不改变 32px 控件高度。
  const scrollable = className?.split(/\s+/).includes("cap-seg--scroll") ?? false;
  const layoutKey = `${value}|${options.map((o) => `${o.label}:${o.count ?? ""}`).join("|")}`;
  // 滑动药丸（2026-12-18 选型 04-A，见 ui-themes/26）：绝对定位的 .cap-seg-thumb
  // 跟随选中项，几何从按钮实测写入 --cap-seg-thumb-x / -w。首帧只定位不滑动
  //（下一帧才置 data-seg-thumb="ready" 打开过渡），之后切换与尺寸变化都会重测。
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const apply = () => {
      const active = root.querySelector<HTMLElement>('.cap-seg-btn[aria-selected="true"]');
      if (!active) {
        root.removeAttribute("data-seg-thumb");
        return;
      }
      root.style.setProperty("--cap-seg-thumb-x", `${active.offsetLeft}px`);
      root.style.setProperty("--cap-seg-thumb-w", `${active.offsetWidth}px`);
      if (root.getAttribute("data-seg-thumb") !== "ready") {
        requestAnimationFrame(() => {
          if (root.isConnected) root.setAttribute("data-seg-thumb", "ready");
        });
      }
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(root);
    return () => observer.disconnect();
  }, [value, layoutKey]);
  /** 键盘切换：先改值，再把焦点落到新选中的 tab（roving tabindex 的标准行为） */
  const select = (nextIndex: number) => {
    const option = options[nextIndex];
    if (!option) return;
    onChange(option.value);
    refs.current[nextIndex]?.focus();
  };
  const move = (delta: number) => {
    if (options.length === 0) return;
    select((index + delta + options.length) % options.length);
  };
  const list = (
    <div
      ref={rootRef}
      className={`cap-seg${className ? ` ${className}` : ""}`}
      role="tablist"
      aria-label={label}
    >
      <span className="cap-seg-thumb" aria-hidden="true" />
      {options.map((o, i) => (
        <button
          key={o.value}
          id={tabId(o.value)}
          ref={(node) => {
            refs.current[i] = node;
          }}
          type="button"
          role="tab"
          className="cap-seg-btn"
          aria-selected={value === o.value}
          aria-controls={idPrefix && panelId ? panelId : undefined}
          tabIndex={idPrefix ? (i === index ? 0 : -1) : undefined}
          onClick={() => onChange(o.value)}
          onKeyDown={
            idPrefix
              ? (e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    move(e.key === "ArrowRight" ? 1 : -1);
                  } else if (e.key === "Home") {
                    e.preventDefault();
                    select(0);
                  } else if (e.key === "End") {
                    e.preventDefault();
                    select(options.length - 1);
                  }
                }
              : undefined
          }
        >
          <span className="cap-seg-label">{o.label}</span>
          {typeof o.count === "number" && (
            <span className="cap-seg-count" aria-hidden="true">
              {o.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
  if (!scrollable) return list;
  return (
    <>
      {list}
      <SegScrollRail scrollerRef={rootRef} layoutKey={layoutKey} />
    </>
  );
}

export function EmptyState({
  icon,
  text,
  actionLabel,
  onAction,
  className,
  tone = "normal",
}: {
  icon: ReactNode;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
  /** 读取失败用 `error`：图标与标题进入语义色，说明仍是中性色（不整块飘红） */
  tone?: "normal" | "error";
}) {
  return (
    <div
      className={`cap-empty${tone === "error" ? " is-error" : ""}${className ? ` ${className}` : ""}`}
    >
      {icon}
      <p>{text}</p>
      {actionLabel && onAction ? (
        <button type="button" className="cap-link" onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

/** 字节数 → 紧凑文案（1.2 MB / 320 KB / 800 B）。仅展示，不参与判定。 */
export function sizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
