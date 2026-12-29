import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Copy, Eye } from "lucide-react";
import SettingsGroup from "../SettingsGroup";
import StatusBadge from "../../ui/StatusBadge";
import EmptyState from "../../ui/EmptyState";
import Spinner from "../../ui/Spinner";
import { useLocale } from "../../../hooks/useLocale";
import { useWorkbenchPageActive } from "../../../lib/windowHost";
import { copyText } from "../../../lib/clipboard";
import { formatLocalStamp } from "../../../lib/format";
import { creativeInvoke } from "../../../workbench/creative/ipc";
import "./novelAnnotationResponseHistory.css";

type Metadata = {
  id: string; requestId: string; handoffId: string; projectId: string; chapterId: string;
  annotationId: string; annotationRevision: number; chapterRevision: number; chapterSha256: string;
  packageId: string; proposalSha256: string; targetAgentId: string; receivedAt: string;
  epochChanged: boolean; status: "orphaned";
};
type Cursor = { receivedAt: string; id: string };
type Page = { items: Metadata[]; nextCursor?: Cursor | null };
type Detail = { metadata: Metadata; proposalJson: string; status: "historical_detached" };
type Proposal = { packageId: string; before: string; after: string; reason: string };

function exactIdentity(item: Metadata, detail: Metadata) {
  return !!detail && detail.status === "orphaned" && item.id === detail.id &&
    item.requestId === detail.requestId && item.handoffId === detail.handoffId &&
    item.projectId === detail.projectId && item.chapterId === detail.chapterId &&
    item.annotationId === detail.annotationId && item.annotationRevision === detail.annotationRevision &&
    item.chapterRevision === detail.chapterRevision && item.chapterSha256 === detail.chapterSha256 &&
    item.packageId === detail.packageId && item.proposalSha256 === detail.proposalSha256;
}

function detailInput(item: Metadata) {
  return { responseId: item.id, requestId: item.requestId, handoffId: item.handoffId,
    expectedProjectId: item.projectId, expectedChapterId: item.chapterId,
    expectedAnnotationId: item.annotationId, expectedPackageId: item.packageId,
    expectedProposalSha256: item.proposalSha256 };
}

export default function NovelAnnotationResponseHistory() {
  const { t } = useLocale();
  const active = useWorkbenchPageActive();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Metadata[]>([]);
  const [next, setNext] = useState<Cursor | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState(false);
  const [selected, setSelected] = useState<Metadata>();
  const [detail, setDetail] = useState<{ raw: Detail; proposal: Proposal }>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [copyState, setCopyState] = useState<"ok" | "failed">();
  const alive = useRef(false);
  const generation = useRef(0);
  const selection = useRef(0);
  const listPending = useRef(false);
  const openRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  const close = useCallback(() => {
    generation.current += 1; selection.current += 1; openRef.current = false;
    listPending.current = false;
    setOpen(false); setItems([]); setNext(null); setListLoading(false); setListError(false);
    setSelected(undefined); setDetail(undefined); setDetailLoading(false); setDetailError(false); setCopyState(undefined);
  }, []);
  useEffect(() => {
    alive.current = true;
    const hidden = () => { if (document.hidden) close(); };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      alive.current = false; generation.current += 1; selection.current += 1;
      openRef.current = false; listPending.current = false;
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [close]);
  useEffect(() => { if (active === false) close(); }, [active, close]);

  const current = (captured: number) => alive.current && openRef.current && activeRef.current !== false &&
    !document.hidden && generation.current === captured;

  async function loadPage(cursor: Cursor | null) {
    if (listPending.current || !openRef.current) return;
    const captured = generation.current;
    listPending.current = true; setListLoading(true); setListError(false);
    try {
      const page = await creativeInvoke<Page>("novel_annotation_revision_history_list", { cursor });
      if (!current(captured)) return;
      if (!page || !Array.isArray(page.items) || page.items.length > 50 ||
        page.items.some(item => !item || item.status !== "orphaned" || !item.id || !item.projectId ||
          !item.chapterId || !item.packageId || !item.proposalSha256)
        || (page.nextCursor && (!page.nextCursor.id || !page.nextCursor.receivedAt ||
          page.nextCursor.id !== page.items.at(-1)?.id))) throw new Error("history metadata mismatch");
      setItems(previous => cursor ? [...previous, ...page.items.filter(item => !previous.some(old => old.id === item.id))] : page.items);
      setNext(page.nextCursor ?? null);
    } catch {
      if (current(captured)) setListError(true);
    } finally {
      if (current(captured)) { listPending.current = false; setListLoading(false); }
    }
  }

  function toggle() {
    if (openRef.current) return close();
    if (activeRef.current === false || document.hidden) return;
    generation.current += 1; openRef.current = true; setOpen(true);
    void loadPage(null);
  }

  function closeDetail() {
    selection.current += 1;
    setSelected(undefined); setDetail(undefined); setDetailLoading(false); setDetailError(false); setCopyState(undefined);
  }

  async function view(item: Metadata, copy = false) {
    if (!openRef.current || (copy && detailLoading)) return;
    const captured = generation.current, selectedVersion = ++selection.current;
    const stillCurrent = () => current(captured) && selection.current === selectedVersion;
    setSelected(item); setDetail(undefined); setDetailLoading(true); setDetailError(false); setCopyState(undefined);
    try {
      const raw = await creativeInvoke<Detail>("novel_annotation_revision_history_detail", { input: detailInput(item) });
      if (!stillCurrent()) return;
      if (!raw || raw.status !== "historical_detached" || !exactIdentity(item, raw.metadata)) throw new Error("history identity mismatch");
      const proposal = JSON.parse(raw.proposalJson) as Proposal;
      if (!proposal || Object.keys(proposal).length !== 4 || proposal.packageId !== item.packageId ||
        ![proposal.before, proposal.after, proposal.reason].every(value => typeof value === "string")) {
        throw new Error("history payload mismatch");
      }
      setDetail({ raw, proposal });
      if (copy) {
        const copied = await copyText(raw.proposalJson);
        if (stillCurrent()) setCopyState(copied ? "ok" : "failed");
      }
    } catch {
      if (stillCurrent()) copy ? setCopyState("failed") : setDetailError(true);
    } finally {
      if (stillCurrent()) setDetailLoading(false);
    }
  }

  const shown = open && active !== false && !document.hidden;
  const detailId = id + "-detail";
  const selectedStamp = formatLocalStamp(selected?.receivedAt);
  return <SettingsGroup title={t("settings.data.novelHistory.title")} description={t("settings.data.novelHistory.desc")}
    actions={<button type="button" className="btn ghost sm" aria-expanded={shown} aria-controls={id} onClick={toggle}>
      <ChevronDown size={14} aria-hidden="true" className={"collapsible-chevron" + (shown ? " is-open" : "")} />
      {t(shown ? "settings.data.novelHistory.close" : "settings.data.novelHistory.open")}
    </button>}>
    <div id={id} hidden={!shown} className="settings-novel-history">
      {shown && <>
        {items.length > 0 && <div className="settings-novel-history-list">
          {items.map(item => {
            const stamp = formatLocalStamp(item.receivedAt);
            return <div key={item.id} className="setting-row settings-novel-history-row" data-selected={selected?.id === item.id ? "true" : undefined}>
            <div className="settings-novel-history-meta">
              <div className="settings-novel-history-title">
                <StatusBadge tone="neutral" size="sm">{t("settings.data.novelHistory.historical")}</StatusBadge>
                <span>{item.targetAgentId}</span>
              </div>
              <span className="settings-group-desc">{t("settings.data.novelHistory.project")}: {item.projectId}</span>
              <span className="settings-group-desc">{stamp ? t("settings.data.stamp", stamp) : t("settings.data.timeUnknown")}</span>
            </div>
            <button type="button" className="btn ghost sm" aria-expanded={selected?.id === item.id}
              aria-current={selected?.id === item.id ? "true" : undefined}
              aria-controls={selected?.id === item.id ? detailId : undefined}
              onClick={() => selected?.id === item.id ? closeDetail() : void view(item)}>
              <Eye size={14} aria-hidden="true" />
              {t(selected?.id === item.id ? "settings.data.novelHistory.hideDetail" : "settings.data.novelHistory.detail")}
            </button>
          </div>;
          })}
        </div>}
        {listLoading && <div role="status" className="settings-actions-row"><Spinner size={12} />{t("settings.data.novelHistory.loading")}</div>}
        {listError ? <EmptyState role="alert" size="sm" title={t("settings.data.novelHistory.readError")}
          action={<button type="button" className="btn sm" onClick={() => void loadPage(next)}>{t("settings.data.novelHistory.retry")}</button>} />
          : !listLoading && items.length === 0 && <EmptyState size="sm" title={t("settings.data.novelHistory.empty")} />}
        {!listError && next && <button type="button" className="btn ghost sm" disabled={listLoading}
          onClick={() => void loadPage(next)}>{t("settings.data.novelHistory.loadMore")}</button>}
        {selected && <section id={detailId} className="settings-novel-history-detail" aria-label={t("settings.data.novelHistory.detail")}>
          <header className="settings-novel-history-detail-head">
            <strong>{t("settings.data.novelHistory.agent")}: {selected.targetAgentId}</strong>
            <span className="settings-group-desc">{selectedStamp ? t("settings.data.stamp", selectedStamp) : t("settings.data.timeUnknown")}</span>
          </header>
          {detailLoading && <div role="status" className="settings-actions-row"><Spinner size={12} />{t("settings.data.novelHistory.loading")}</div>}
          {detailError && <EmptyState role="alert" size="sm" title={t("settings.data.novelHistory.detailError")}
            action={<button type="button" className="btn sm" onClick={() => void view(selected)}>{t("settings.data.novelHistory.retry")}</button>} />}
          {detail && <>
            <StatusBadge tone="warning" size="sm">{t(detail.raw.metadata.epochChanged ? "settings.data.novelHistory.stale" : "settings.data.novelHistory.detached")}</StatusBadge>
            <div className="settings-kv-list">
              <div className="settings-kv-row"><span className="settings-kv-label">{t("settings.data.novelHistory.project")}</span><span className="settings-kv-value">{selected.projectId}</span></div>
              <div className="settings-kv-row"><span className="settings-kv-label">{t("settings.data.novelHistory.chapter")}</span><span className="settings-kv-value">{selected.chapterId}</span></div>
              <div className="settings-kv-row"><span className="settings-kv-label">{t("settings.data.novelHistory.revision")}</span><span className="settings-kv-value">{selected.chapterRevision}</span></div>
            </div>
            <dl className="settings-novel-history-proposal">
              <dt>{t("settings.data.novelHistory.before")}</dt><dd>{detail.proposal.before}</dd>
              <dt>{t("settings.data.novelHistory.after")}</dt><dd>{detail.proposal.after}</dd>
              <dt>{t("settings.data.novelHistory.reason")}</dt><dd>{detail.proposal.reason}</dd>
            </dl>
            <div className="settings-actions-row">
              <button type="button" className="btn sm" onClick={() => void view(selected, true)} disabled={detailLoading}>
                <Copy size={14} aria-hidden="true" />{t("settings.data.novelHistory.copy")}
              </button>
              <button type="button" className="btn ghost sm" onClick={closeDetail}>{t("settings.data.novelHistory.hideDetail")}</button>
            </div>
          </>}
          {copyState && <p className="setting-note" role={copyState === "ok" ? "status" : "alert"}>{t(copyState === "ok" ? "settings.data.novelHistory.copyDone" : "settings.data.novelHistory.copyError")}</p>}
        </section>}
      </>}
    </div>
  </SettingsGroup>;
}
