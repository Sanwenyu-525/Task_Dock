//! 游戏概览的制作事项摘要：只使用项目上下文，完整编辑与详情由父级导航承接。

import { useId, useMemo } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import type { WorkspaceItemStatus } from "../../../../lib/contracts/models";
import type { WorkspaceProjectContext } from "../../../../workspace/workspaceProjectContextTypes";
import { ITEM_STATUS_LABEL } from "../../../projectPanelText";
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

export default function GameProductionOverview({ ctx, onOpenItem, onOpenItems }: GameProductionOverviewProps) {
  const headingId = useId();
  const items = useMemo(() => ctx.items
    .filter((item) => item.status !== "archived")
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.sortOrder - b.sortOrder), [ctx.items]);
  const done = items.filter((item) => item.status === "done").length;
  const percent = items.length ? Math.floor(done * 100 / items.length) : 0;
  const loading = ctx.itemsStatus === "idle" || ctx.itemsStatus === "loading";
  const failed = ctx.itemsStatus === "error";
  // 刷新失败可以保留上次成功内容；首次读取失败不展示误导性的零进度。
  const showItems = items.length > 0;

  return (
    <section className="game-production-overview" aria-labelledby={headingId}>
      <header className="game-production-heading">
        <div>
          <h2 id={headingId}>制作事项</h2>
          <p className="game-production-caption">未归档事项的完成情况</p>
        </div>
        {showItems ? (
          <div className="game-production-count">
            <strong>{done} / {items.length}</strong>
            <span>项已完成</span>
          </div>
        ) : null}
      </header>

      {showItems ? (
        <div className="game-production-progress">
          <progress aria-label="制作事项完成进度" max={items.length} value={done} />
          <span>{percent}%</span>
        </div>
      ) : null}

      {loading ? <p className="game-production-state" role="status">{showItems ? "正在刷新制作事项…" : "正在加载制作事项…"}</p> : null}
      {failed ? (
        <div className="game-production-state game-production-error" role="alert">
          <span>{showItems ? "显示上次读取的事项；刷新失败：" : "制作事项读取失败："}{ctx.itemsError || "请稍后重试"}</span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void ctx.reload()}>重试</button>
        </div>
      ) : null}

      {ctx.itemsStatus === "ready" && !showItems ? (
        <div className="game-production-empty">
          <strong>{ctx.items.length ? "暂无未归档事项" : "还没有制作事项"}</strong>
          <p>{ctx.items.length ? "已归档事项可在全部制作事项中查看。" : "在制作事项中记录要完成的工作，进度会显示在这里。"}</p>
        </div>
      ) : null}

      {showItems ? (
        <ul className="game-production-list" aria-label="制作事项摘要">
          {items.slice(0, VISIBLE_ITEMS).map((item) => {
            const stage = item.stage.trim();
            const title = item.title.trim();
            const showStage = stage && stage !== title && stage !== ITEM_STATUS_LABEL[item.status]
              && !title.startsWith(stage + "：") && !title.startsWith(stage + ":");
            const statusId = `${headingId}-status-${item.id}`;
            const stageId = `${headingId}-stage-${item.id}`;
            return (
              <li key={item.id}>
                <button type="button" className="game-production-item" onClick={() => onOpenItem(item.id)} aria-label={`打开制作事项：${item.title}`} aria-describedby={showStage ? `${statusId} ${stageId}` : statusId}>
                  <span className="game-production-item-content">
                    <strong className="game-production-item-title" data-tip={item.title}>{item.title}</strong>
                    <span className="game-production-item-meta">
                      <span id={statusId} className="game-production-item-status" data-status={item.status}>{ITEM_STATUS_LABEL[item.status]}</span>
                      {showStage && <span id={stageId} className="game-production-item-stage">{stage}</span>}
                    </span>
                  </span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      <footer className="game-production-footer">
        {items.length > VISIBLE_ITEMS ? <span className="game-production-caption">显示前 {VISIBLE_ITEMS} 项，受阻事项优先</span> : null}
        <button type="button" className="ws-btn ws-btn-quiet" onClick={onOpenItems}>查看全部制作事项 <ArrowRight size={13} aria-hidden="true" /></button>
      </footer>
    </section>
  );
}
