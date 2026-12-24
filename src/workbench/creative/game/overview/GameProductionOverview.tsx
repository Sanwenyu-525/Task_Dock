//! 制作推进卡：完成度环形进度、状态分布分段条与按阻塞优先的前 6 条事项；
//! 点击事项行打开详情抽屉，完整编辑与定位由父级 `onOpenItem` 承接。

import { useId, useMemo, useState, type CSSProperties } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Circle,
  Play,
} from "lucide-react";
import type { WorkspaceItemStatus } from "../../../../lib/contracts/models";
import type { WorkspaceProjectContext } from "../../../../workspace/workspaceProjectContextTypes";
import { ITEM_STATUS_LABEL } from "../../../projectPanelText";
import ItemDrawer from "./ItemDrawer";
import "./production.css";

export interface GameProductionOverviewProps {
  ctx: WorkspaceProjectContext;
  onOpenItem: (id: string) => void;
  onOpenItems: () => void;
}

const STATUS_ORDER: Record<WorkspaceItemStatus, number> = {
  blocked: 0, doing: 1, todo: 2, done: 3, archived: 4,
};
const VISIBLE_ITEMS = 6;

const STATUS_ICON: Record<WorkspaceItemStatus, typeof Circle> = {
  blocked: AlertCircle,
  doing: Play,
  todo: Circle,
  done: CheckCircle2,
  archived: Circle,
};

const LEGEND_ORDER: WorkspaceItemStatus[] = ["blocked", "doing", "todo", "done"];
const SEG_ORDER: WorkspaceItemStatus[] = ["done", "blocked", "doing", "todo"];

export default function GameProductionOverview({ ctx, onOpenItem, onOpenItems }: GameProductionOverviewProps) {
  const headingId = useId();
  const [drawerId, setDrawerId] = useState<string | null>(null);

  const items = useMemo(() => ctx.items
    .filter((item) => item.status !== "archived")
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.sortOrder - b.sortOrder), [ctx.items]);

  const done = items.filter((item) => item.status === "done").length;
  const percent = items.length ? Math.floor((done * 100) / items.length) : 0;
  const loading = ctx.itemsStatus === "idle" || ctx.itemsStatus === "loading";
  const failed = ctx.itemsStatus === "error";
  // 刷新失败可以保留上次成功内容；首次读取失败不展示误导性的零进度。
  const showItems = items.length > 0;

  const counts = useMemo(() => {
    const result: Record<WorkspaceItemStatus, number> = { blocked: 0, doing: 0, todo: 0, done: 0, archived: 0 };
    for (const item of items) result[item.status] += 1;
    return result;
  }, [items]);

  const drawerItem = drawerId ? ctx.items.find((item) => item.id === drawerId) ?? null : null;

  return (
    <section className="game-production-overview" aria-labelledby={headingId}>
      <header className="gp-head">
        <div className="gp-head-copy">
          <h2 id={headingId}>制作推进</h2>
          <p className="gp-caption">
            {items.length ? `按阻塞优先展示前 ${VISIBLE_ITEMS} 项 · 共 ${items.length} 项未归档事项` : "未归档事项的完成情况"}
          </p>
        </div>
        <button type="button" className="go-link-btn" onClick={onOpenItems}>
          全部事项 <ArrowRight size={13} aria-hidden="true" />
        </button>
      </header>

      {showItems ? (
        <div className="gp-body">
          <div className="gp-summary">
            <div
              className="gp-ring"
              style={{ "--gp-percent": percent } as CSSProperties}
              role="img"
              aria-label={`制作事项完成度 ${percent}%`}
            >
              <div className="gp-ring-inner">
                <strong>{percent}%</strong>
                <span>已完成</span>
              </div>
            </div>
            <div className="gp-nums">
              <strong>{done} / {items.length}</strong>
              <span>项已完成</span>
            </div>

            <div className="gp-seg" role="img" aria-label="事项状态分布">
              {SEG_ORDER.map((status) => counts[status] > 0 && (
                <i key={status} className={`gp-seg-${status}`} style={{ flex: counts[status] }} />
              ))}
            </div>
            <ul className="gp-legend" aria-label="事项状态图例">
              {LEGEND_ORDER.map((status) => (
                <li key={status}>
                  <i className={`gp-dot gp-dot-${status}`} aria-hidden="true" />
                  {ITEM_STATUS_LABEL[status]} <b>{counts[status]}</b>
                </li>
              ))}
            </ul>
          </div>

          <ul className="gp-list" aria-label="制作事项摘要">
            {items.slice(0, VISIBLE_ITEMS).map((item) => {
              const stage = item.stage.trim();
              const title = item.title.trim();
              const statusLabel = ITEM_STATUS_LABEL[item.status] ?? item.status;
              const showStage = stage && stage !== title && stage !== statusLabel
                && !title.startsWith(`${stage}：`) && !title.startsWith(`${stage}:`);
              const StatusIcon = STATUS_ICON[item.status];
              const rowLabel = `打开制作事项：${item.title}（${statusLabel}${showStage && stage ? `，${stage}` : ""}）`;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`gp-row${item.status === "blocked" ? " is-blocked" : ""}`}
                    onClick={() => setDrawerId(item.id)}
                    aria-label={rowLabel}
                  >
                    <span className={`gp-status gp-status-${item.status}`} aria-hidden="true">
                      <StatusIcon size={12} />
                    </span>
                    <span className="gp-title" data-tip={item.title}>{item.title}</span>
                    {showStage && <span className="gp-stage">{stage}</span>}
                    <ChevronRight size={13} className="gp-chev" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {loading ? <p className="gp-state" role="status">{showItems ? "正在刷新制作事项…" : "正在加载制作事项…"}</p> : null}
      {failed ? (
        <div className="gp-state gp-error" role="alert">
          <span>{showItems ? "显示上次读取的事项；刷新失败：" : "制作事项读取失败："}{ctx.itemsError || "请稍后重试"}</span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void ctx.reload()}>重试</button>
        </div>
      ) : null}

      {ctx.itemsStatus === "ready" && !showItems ? (
        <div className="gp-empty">
          <strong>{ctx.items.length ? "暂无未归档事项" : "还没有制作事项"}</strong>
          <p>{ctx.items.length ? "已归档事项可在全部制作事项中查看。" : "在制作事项中记录要完成的工作，进度会显示在这里。"}</p>
        </div>
      ) : null}

      {showItems && items.length > VISIBLE_ITEMS ? (
        <footer className="gp-footer">
          <span className="gp-caption">显示前 {VISIBLE_ITEMS} 项，受阻事项优先</span>
        </footer>
      ) : null}

      <ItemDrawer item={drawerItem} onClose={() => setDrawerId(null)} onOpenItem={onOpenItem} />
    </section>
  );
}
