import { CalendarDays, Check, ChevronRight, FileText, ListChecks, Package, Plus, ReceiptText, ShoppingBag, ShoppingBasket } from "lucide-react";
import type { Task } from "../../lib/bridge";
import {
  formatLifeDate, formatMoneyMinor,
  type LifeCurrencyTotal, type LifeDocumentLink, type LifeEventSummary, type LifeOverview,
} from "../../lib/lifeBridge";
import { EmptyState } from "../ui";
import { receiptStateInfo } from "./receiptState";

/** 单条记录金额展示：单币种一行；多币种逐行列出，绝不把不同货币合成一个数。 */
function eventAmountText(event: LifeEventSummary): string {
  const totals: LifeCurrencyTotal[] = event.totals ?? [];
  if (totals.length > 0) {
    return totals
      .map((total) => {
        const amount = formatMoneyMinor(total.total_price_minor, total.currency, total.amount_scale);
        return total.currency ? amount : `未标注货币 ${amount}`;
      })
      .join("\n");
  }
  return formatMoneyMinor(event.total_price_minor, event.currency, event.amount_scale) || "未记金额";
}

export function LifeStats({ overview }: { overview: LifeOverview | null }) {
  const stats = [
    { label: "累计购买", icon: ShoppingBag, value: overview?.purchase_count, unit: "笔" },
    { label: "近 30 天购买", icon: CalendarDays, value: overview?.purchases_last_30_days, unit: "笔" },
    { label: "已记录商品", icon: Package, value: overview?.item_count, unit: "种" },
    { label: "关联票据", icon: ReceiptText, value: overview?.receipt_count, unit: "张" },
  ];
  return (
    <dl className="life-stats ui-adaptive-grid" aria-label="生活概览">
      {stats.map(({ label, value, unit, icon: Icon }) => (
        <div className="life-stat" key={label}>
          <dt><Icon size={15} aria-hidden="true" />{label}</dt>
          <dd><strong>{value ?? "—"}</strong>{value !== undefined && unit}</dd>
        </div>
      ))}
    </dl>
  );
}

export function RecentPurchases({ events, selectedId, onOpen }: {
  events: LifeEventSummary[];
  selectedId?: string;
  onOpen: (id: string) => void;
}) {
  return (
    <section className="life-section life-recent" aria-labelledby="life-recent-title">
      <div className="life-section-head">
        <h2 id="life-recent-title">最近购买</h2>
        <span className="life-muted">{events.length} 条</span>
      </div>
      {events.length === 0 ? (
        <EmptyState size="sm" icon={<ShoppingBasket size={22} />} title="尚无购买记录"
          hint="点击「记录购买」，填入商品名称即可保存第一笔。" />
      ) : (
        <ul className="life-event-list">
          {events.map((event) => (
            <li key={event.id}>
              <button type="button" className="life-event-row" aria-current={event.id === selectedId || undefined}
                onClick={() => onOpen(event.id)}>
                <span className="life-event-body">
                  <span className="life-event-title">{event.item_names.join("、") || event.title}</span>
                  <span className="life-event-meta">
                    <time className="life-event-date" dateTime={event.occurred_at}>{formatLifeDate(event.occurred_at)}</time>
                    {event.merchant && <span>{event.merchant}</span>}
                    {event.link_count > 0 && <span>{event.link_count} 张票据</span>}
                  </span>
                </span>
                <span className="life-event-amount">{eventAmountText(event)}</span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function LifeTasks({ tasks, busyIds, onAdd, onToggle }: {
  tasks: Task[];
  busyIds: ReadonlySet<string>;
  onAdd: () => void;
  onToggle: (task: Task) => void;
}) {
  return (
    <section className="life-section life-tasks" aria-labelledby="life-todo-title">
      <div className="life-section-head">
        <h2 id="life-todo-title"><ListChecks size={17} aria-hidden="true" />生活待办</h2>
        <button type="button" className="btn sm" onClick={onAdd}>
          <Plus size={13} aria-hidden="true" /> 新增待办
        </button>
      </div>
      {tasks.length === 0 ? (
        <EmptyState size="sm" title="暂无生活待办" hint="添加要办的事，可设置截止日期或提醒。" />
      ) : (
        <ul className="life-task-list">
          {tasks.map((task) => (
            <li key={task.id} className={task.status === "completed" ? "is-done" : ""}>
              <button type="button" className="life-task-check" aria-pressed={task.status === "completed"} disabled={busyIds.has(task.id)}
                aria-label={`${task.status === "pending" ? "完成" : "恢复"} ${task.title}`} onClick={() => onToggle(task)}>
                {task.status === "completed" && <Check size={13} aria-hidden="true" />}
              </button>
              <span className="life-task-title">{task.title}</span>
              <span className="life-muted life-task-time">
                {task.remind_at ? `提醒 ${formatLifeDate(task.remind_at)}` : task.due_at ? `截止 ${formatLifeDate(task.due_at)}` : "未设置时间"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function LifeReceipts({ links, total, onOpen }: {
  links: LifeDocumentLink[];
  total: number;
  onOpen: (link: LifeDocumentLink) => void;
}) {
  return (
    <section className="life-section life-receipts" aria-labelledby="life-receipt-title">
      <div className="life-section-head">
        <h2 id="life-receipt-title"><ReceiptText size={17} aria-hidden="true" />票据资料</h2>
        <span className="life-muted">{total > links.length ? `最近 ${links.length} 张` : `${links.length} 张`}</span>
      </div>
      {links.length === 0 ? (
        <EmptyState size="sm" title="暂无票据" hint="打开商品或购买记录，在详情中从文件暂存关联票据。" />
      ) : (
        <ul className="life-receipt-list">
          {links.map((link) => {
            const receipt = receiptStateInfo(link);
            return (
              <li key={link.id}>
                <button type="button" className="life-receipt-row" onClick={() => onOpen(link)}>
                  <FileText size={15} aria-hidden="true" />
                  <span className="life-receipt-name">{link.document_name || "生活票据"}</span>
                  <span className={`life-chip ${receipt.tone}`}>{receipt.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
