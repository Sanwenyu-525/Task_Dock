import { CalendarDays, Check, ChevronRight, FileText, ListChecks, Package, Plus, ReceiptText, ShoppingBag, ShoppingBasket } from "lucide-react";
import type { Task } from "../../lib/bridge";
import { formatDue } from "../../lib/format";
import {
  formatLifeDate, formatMoneyMinor,
  type LifeCurrencyTotal, type LifeDocumentLink, type LifeEventSummary, type LifeOverview,
} from "../../lib/lifeBridge";
import { EmptyState } from "../ui";
import { receiptStateInfo } from "./receiptState";
import { RECEIPTS_PER_PAGE } from "./useLifeDashboard";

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

type SectionData<T> = { data: T | null; error: string | null; reload: () => Promise<void> };

export function LifeReadStatus({ label, section }: { label: string; section: SectionData<unknown> }) {
  if (section.error) return (
    <div className="life-banner error" role="alert">
      <span>{label}读取失败：{section.error}</span>
      <button type="button" className="btn sm" onClick={() => void section.reload()}>重试</button>
    </div>
  );
  return section.data === null ? <p className="life-muted" role="status">正在读取{label}…</p> : null;
}

export function RecentPurchases({ section, selectedId, onOpen }: {
  section: SectionData<LifeEventSummary[]>;
  selectedId?: string;
  onOpen: (id: string) => void;
}) {
  const events = section.data;
  return (
    <section className="life-section life-recent" aria-labelledby="life-recent-title">
      <div className="life-section-head">
        <h2 id="life-recent-title">最近购买</h2>
        {events && <span className="life-muted">{events.length} 条</span>}
      </div>
      <LifeReadStatus label="购买记录" section={section} />
      {events === null ? null : events.length === 0 ? (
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

export function LifeTasks({ section, busyIds, onAdd, onToggle }: {
  section: SectionData<Task[]>;
  busyIds: ReadonlySet<string>;
  onAdd: () => void;
  onToggle: (task: Task) => void;
}) {
  const tasks = section.data;
  return (
    <section className="life-section life-tasks" aria-labelledby="life-todo-title">
      <div className="life-section-head">
        <h2 id="life-todo-title"><ListChecks size={17} aria-hidden="true" />生活待办</h2>
        <button type="button" className="btn sm" onClick={onAdd}>
          <Plus size={13} aria-hidden="true" /> 新增待办
        </button>
      </div>
      <LifeReadStatus label="待办" section={section} />
      {tasks === null ? null : tasks.length === 0 ? (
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
                {task.remind_at ? `提醒 ${formatDue(task.remind_at)}` : task.due_at ? `截止 ${formatDue(task.due_at)}` : "未设置时间"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function LifeReceipts({ section, total, page, onPage, onOpen, onLocate }: {
  section: SectionData<LifeDocumentLink[]>;
  total?: number;
  page: number;
  onPage: (page: number) => void;
  onOpen: (link: LifeDocumentLink) => void;
  onLocate: (link: LifeDocumentLink) => void;
}) {
  const links = section.data;
  const visible = links?.slice(0, RECEIPTS_PER_PAGE) ?? [];
  const hasNext = !!links && links.length > RECEIPTS_PER_PAGE;
  const offset = page * RECEIPTS_PER_PAGE;
  return (
    <section className="life-section life-receipts" aria-labelledby="life-receipt-title">
      <div className="life-section-head">
        <h2 id="life-receipt-title"><ReceiptText size={17} aria-hidden="true" />票据资料</h2>
        {total !== undefined && <span className="life-muted">{total} 张</span>}
      </div>
      <LifeReadStatus label="票据" section={section} />
      {links === null ? null : links.length === 0 ? (
        <EmptyState size="sm" title="暂无票据" hint="打开商品或购买记录，在详情中从文件暂存关联票据。" />
      ) : (
        <ul className="life-receipt-list">
          {visible.map((link) => {
            const receipt = receiptStateInfo(link);
            return (
              <li key={link.id}>
                <button type="button" className="life-receipt-row" onClick={() => onOpen(link)}>
                  <FileText size={15} aria-hidden="true" />
                  <span className="life-receipt-name">{link.document_name || "生活票据"}</span>
                  <span className={`life-chip ${receipt.tone}`}>{receipt.label}</span>
                </button>
                <button type="button" className="icon-btn sm" aria-label={`查看${link.document_name || "票据"}关联的${link.owner_type === "item" ? "商品" : "记录"}`}
                  data-tip="查看关联详情" onClick={() => onLocate(link)}><ChevronRight size={14} aria-hidden="true" /></button>
              </li>
            );
          })}
        </ul>
      )}
      {(page > 0 || hasNext) && (
        <nav className="life-receipt-pages" aria-label="票据分页">
          {visible.length > 0 && <span className="life-muted">第 {offset + 1}–{offset + visible.length} 张</span>}
          <button type="button" className="btn sm" disabled={!page} onClick={() => onPage(page - 1)}>上一页票据</button>
          <button type="button" className="btn sm" disabled={!hasNext} onClick={() => onPage(page + 1)}>下一页票据</button>
        </nav>
      )}
    </section>
  );
}
