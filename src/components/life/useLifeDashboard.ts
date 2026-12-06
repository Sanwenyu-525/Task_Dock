import { useCallback, useEffect, useRef, useState } from "react";
import { listTasks } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { lifeOverview, lifeEventsRecent, lifeDocumentLinksList, lifeItemsList } from "../../lib/lifeBridge";

export const LIFE_CATEGORY = "生活";

async function readTasks() {
  const pending = await listTasks({ category: LIFE_CATEGORY, status: "pending", limit: 30 });
  const completed = pending.length < 30
    ? await listTasks({ category: LIFE_CATEGORY, status: "completed", sort: "completed", limit: 30 - pending.length })
    : [];
  const completedIds = new Set(completed.map(task => task.id));
  return [...pending.filter(task => !completedIds.has(task.id)), ...completed];
}

const readEvents = () => lifeEventsRecent(20, "purchase");
export const RECEIPTS_PER_PAGE = 6;

/** 每个区块独立回读和重试，刷新失败时仍保留上一次成功的数据。 */
function useSection<T>(read: () => Promise<T>, active: boolean) {
  const [result, setResult] = useState<{ source: typeof read; data: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const version = useRef(0);
  const currentRead = useRef<(() => Promise<T>) | null>(null);
  const reload = useCallback(async () => {
    const source = currentRead.current;
    if (!source) return;
    const request = ++version.current;
    setError(null);
    try {
      const next = await source();
      if (request === version.current) setResult({ source, data: next });
    } catch (reason) {
      if (request === version.current) setError(errorMessage(reason));
    }
  }, []);
  useEffect(() => {
    currentRead.current = active ? read : null;
    void reload();
    return () => { currentRead.current = null; version.current += 1; };
  }, [active, read, reload]);
  return { data: result?.source === read ? result.data : null, error, reload };
}

export function useLifeDashboard(active: boolean, search: string) {
  const overview = useSection(lifeOverview, active);
  const events = useSection(readEvents, active);
  const [receiptPage, setReceiptPage] = useState(0);
  const readLinks = useCallback(() => lifeDocumentLinksList(null, null, {
    offset: receiptPage * RECEIPTS_PER_PAGE, limit: RECEIPTS_PER_PAGE + 1,
  }), [receiptPage]);
  const links = useSection(readLinks, active);
  useEffect(() => {
    if (receiptPage > 0 && links.data?.length === 0) setReceiptPage(receiptPage - 1);
  }, [receiptPage, links.data]);
  const tasks = useSection(readTasks, active);
  const readItems = useCallback(() => lifeItemsList({ query: search || null, limit: 60 }), [search]);
  const items = useSection(readItems, active);
  const reload = async () => {
    await Promise.all([overview.reload(), events.reload(), tasks.reload(), links.reload(), items.reload()]);
  };
  return { overview, events, links, tasks, items, receiptPage, setReceiptPage, reload };
}
