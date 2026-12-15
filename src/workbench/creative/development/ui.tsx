//! 开发工作空间（D1）共享展示原件（2026-11-28）。
//!
//! 只做展示：不含业务状态、不读 SQLite、不发 IPC。所有页面用同一套指标卡 /
//! 卡片 / 徽标 / 表格骨架，避免七个页面各写一套视觉细节。
//!
//! 数据口径：只按真实字段派生，缺字段显示「未填写 / 未读取」，
//! 不把效果图里的演示数据（DEV-019、42 次构建、95.2% 通过率等）搬进产品界面。

import type { IconComponent } from "../../../components/ui/AgentIcon";
import { useWorkbenchDetailHost, WorkbenchPageDetail } from "../../pageDetail";
import type { WorkspaceItem } from "../../../lib/bridge";
import type { ReactNode } from "react";

export type D1Tone = "brand" | "success" | "warning" | "danger" | "info" | "neutral" | "violet";

/** 事项状态 → 展示文案 / 色调（与 workspace_items.status 一一对应）。 */
export const ITEM_STATUS_META: Record<string, { label: string; tone: D1Tone }> = {
  todo: { label: "待办", tone: "brand" },
  doing: { label: "进行中", tone: "info" },
  blocked: { label: "受阻", tone: "danger" },
  done: { label: "已完成", tone: "success" },
  archived: { label: "归档", tone: "neutral" },
};

/** 看板泳道顺序：待办 → 进行中 → 受阻 → 已完成 → 归档。 */
export const ITEM_BOARD_LANES = ["todo", "doing", "blocked", "done", "archived"] as const;

export function statusLabel(status: string): string {
  return ITEM_STATUS_META[status]?.label ?? status;
}

export function statusTone(status: string): D1Tone {
  return ITEM_STATUS_META[status]?.tone ?? "neutral";
}

/** 交接包 / 验收结论 → 色调。 */
export function verdictTone(verdict: string | null | undefined): D1Tone {
  if (!verdict) return "warning";
  if (verdict === "pass") return "success";
  if (verdict === "fail") return "danger";
  if (verdict === "blocked") return "danger";
  return "warning";
}

/** 构建状态 → 色调。 */
export function buildTone(status: string | null | undefined): D1Tone {
  if (status === "success") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "info";
  return "neutral";
}

export function buildLabel(status: string | null | undefined): string {
  if (status === "success") return "成功";
  if (status === "failed") return "失败";
  if (status === "running") return "进行中";
  if (!status) return "未知";
  return status;
}

/** 风险等级（DWS riskFlag.level：warn / info）→ 展示级别。 */
export function riskLevel(level: string): { text: string; level: "high" | "mid" | "low" } {
  if (level === "warn") return { text: "高", level: "high" };
  return { text: "提示", level: "low" };
}

/** 事项标签：stage 允许用 ` / `、`、`、`+`、`,` 分隔多个标签。 */
export function itemTags(item: WorkspaceItem): string[] {
  if (!item.stage) return [];
  return item.stage
    .split(/[/、+,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3);
}

/** 事项元数据（metadataJson 约定键，全部可选；缺失即未填写，不补默认值）。 */
export interface ItemMetadata {
  note?: string;
  owner?: string;
  dueAt?: string;
  estimate?: string;
  tags?: string[];
}

export function itemMetadata(item: WorkspaceItem): ItemMetadata {
  if (!item.metadataJson) return {};
  try {
    const parsed: unknown = JSON.parse(item.metadataJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const raw = parsed as Record<string, unknown>;
    const meta: ItemMetadata = {};
    if (typeof raw.note === "string" && raw.note.trim()) meta.note = raw.note.trim();
    if (typeof raw.owner === "string" && raw.owner.trim()) meta.owner = raw.owner.trim();
    if (typeof raw.dueAt === "string" && raw.dueAt.trim()) meta.dueAt = raw.dueAt.trim();
    if (typeof raw.estimate === "string" && raw.estimate.trim()) meta.estimate = raw.estimate.trim();
    if (Array.isArray(raw.tags)) {
      meta.tags = raw.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
    }
    return meta;
  } catch {
    // 元数据损坏时按「未填写」展示，不吞错也不伪造内容。
    return {};
  }
}

/** `2026-11-26 16:24`（本机时区，界面展示统一到分钟）。 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `11-28`（卡片脚注只用月-日，避免撑宽泳道）。 */
export function formatMonthDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `2 小时前` / `3 天前`；未来时间按「今天」止步，不做倒计时。 */
export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 0) return "刚刚";
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}

/** 事项短号：用真实 id 的后 6 位，不制造业务编号（模型里没有 DEV-nnn 字段）。 */
export function itemCode(item: WorkspaceItem): string {
  return item.id.slice(-6).toUpperCase();
}

export function stemPath(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** 指标卡：图标方块 + 标签 + 数值。传入 onClick 时渲染为按钮（可按状态筛选）。 */
export function D1Stat({
  icon: Icon,
  label,
  value,
  tone = "brand",
  note,
  size,
  ariaLabel,
  onClick,
  pressed,
}: {
  icon: IconComponent;
  label: string;
  value: ReactNode;
  tone?: D1Tone;
  note?: ReactNode;
  size?: "sm";
  ariaLabel?: string;
  /** 传入后整卡成为按钮；pressed 表达当前是否处于该卡对应的筛选。 */
  onClick?: () => void;
  pressed?: boolean;
}) {
  const body = (
    <>
      <span className="d1-stat-icon" aria-hidden="true">
        <Icon size={22} strokeWidth={1.8} />
      </span>
      <span className="d1-stat-body">
        <span className="d1-stat-label">{label}</span>
        <span className="d1-stat-value">{value}</span>
        {note ? <span className="d1-stat-note">{note}</span> : null}
      </span>
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className="d1-stat"
        data-tone={tone}
        data-size={size}
        aria-pressed={pressed}
        onClick={onClick}
      >
        {body}
      </button>
    );
  }
  return (
    <div className="d1-stat" data-tone={tone} data-size={size} aria-label={ariaLabel}>
      {body}
    </div>
  );
}

/** 卡片：标题 + 右侧动作 + 内容。 */
export function D1Card({
  title,
  icon: Icon,
  actions,
  children,
  footer,
  className,
  ariaLabel,
  headExtra,
  pad,
}: {
  title?: ReactNode;
  icon?: IconComponent;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  ariaLabel?: string;
  headExtra?: ReactNode;
  pad?: "tight" | "none";
}) {
  return (
    <section className={`d1-card${className ? ` ${className}` : ""}`} aria-label={ariaLabel} data-pad={pad}>
      {(title || actions) && (
        <header className="d1-card-head">
          {title ? (
            <h3 className="d1-card-title">
              {Icon ? <Icon size={17} strokeWidth={1.8} aria-hidden="true" /> : null}
              {title}
              {headExtra}
            </h3>
          ) : (
            <span />
          )}
          {actions ? <div className="d1-card-actions">{actions}</div> : null}
        </header>
      )}
      {children}
      {footer ? <div className="d1-card-foot">{footer}</div> : null}
    </section>
  );
}

/** 通用徽标 / 标签。 */
/** 状态行沿用表头的列轨道；占位格不代表真实记录，也不生成操作。 */
export function D1TableEmptyRow({ columns, children }: { columns: number; children: ReactNode }) {
  return <div className="d1-table-row d1-empty-table-row" role="row">
    <span role="cell">{children}</span>
    {Array.from({ length: Math.max(0, columns - 1) }, (_, index) => (
      <span role="cell" key={index}><span aria-hidden="true">—</span></span>
    ))}
  </div>;
}

export function D1Chip({
  children,
  tone = "neutral",
  icon: Icon,
  size,
  plain,
  title,
}: {
  children: ReactNode;
  tone?: D1Tone;
  icon?: IconComponent;
  size?: "sm";
  plain?: boolean;
  title?: string;
}) {
  return (
    <span className="d1-chip" data-tone={tone} data-size={size} data-plain={plain ? "true" : undefined} title={title}>
      {Icon ? <Icon size={13} strokeWidth={1.9} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

/** 带主色的轻量说明条（原型里的紫色提示条）。 */
export function D1Note({
  children,
  tone = "brand",
  icon: Icon,
  actions,
}: {
  children: ReactNode;
  tone?: D1Tone;
  icon?: IconComponent;
  actions?: ReactNode;
}) {
  return (
    <div className="d1-note" data-tone={tone}>
      {Icon ? <Icon size={15} strokeWidth={1.9} aria-hidden="true" /> : null}
      <span>{children}</span>
      {actions ? <span className="d1-note-actions">{actions}</span> : null}
    </div>
  );
}

export function D1Empty({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="d1-empty">
      <span>{children}</span>
      {actions}
    </div>
  );
}

/**
 * 详情面板：沉浸模式下投送到外壳右栏（与原型一致：右栏即事项详情），
 * 右栏不可用（Global 模式 / 窄窗降级）时退回页面内的 aside。
 * 只做容器，内容与交互仍由调用方提供。
 */
export function D1DetailPane({
  code,
  meta,
  onClose,
  label = "详情",
  children,
}: {
  code: ReactNode;
  meta?: ReactNode;
  onClose?: () => void;
  label?: string;
  children: ReactNode;
}) {
  const host = useWorkbenchDetailHost();
  const closeBtn = onClose ? (
    <button type="button" className="d1-icon-btn d1-drawer-close" aria-label={`关闭${label}`} onClick={onClose}>
      <span aria-hidden="true" className="d1-close-glyph">×</span>
    </button>
  ) : null;

  if (host) {
    return (
      <WorkbenchPageDetail
        title={<span className="d1-idchip">{code}</span>}
        actions={
          <span className="d1-detail-head-actions">
            {meta ? <span className="d1-drawer-sub">{meta}</span> : null}
            {closeBtn}
          </span>
        }
      >
        {children}
      </WorkbenchPageDetail>
    );
  }

  return (
    <aside className="d1-drawer" aria-label={label}>
      <header className="d1-drawer-head">
        <span className="d1-idchip">{code}</span>
        {meta ? <span className="d1-drawer-sub">{meta}</span> : null}
        {closeBtn}
      </header>
      {children}
    </aside>
  );
}
