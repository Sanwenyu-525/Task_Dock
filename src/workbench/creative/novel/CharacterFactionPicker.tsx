import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { SearchField } from "../../../components/ui";
import type { CharacterEditorDraft } from "./characterAdoptionIpc";
import { novelWorldviewGet, novelWorldviewList } from "./ipc";
import { errorText, LoadError } from "./shared";
import type { NovelWorldviewEntry } from "./types";

const PAGE_LIMIT = 20;

/** 自由文字与实体关联分别保存；同名候选显示简介，由用户明确选择。 */
export function CharacterFactionPicker({ projectId, draft, setDraft, disabled, nameRefreshKey = 0 }: {
  projectId: string;
  draft: CharacterEditorDraft;
  setDraft: Dispatch<SetStateAction<CharacterEditorDraft>>;
  disabled: boolean;
  nameRefreshKey?: number;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [retry, setRetry] = useState(0);
  const [rows, setRows] = useState<NovelWorldviewEntry[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ projectId: string; query: string; offset: number; busy: boolean } | null>(null);
  const [currentName, setCurrentName] = useState<{ scope: string; name: string } | null>(null);
  const [nameError, setNameError] = useState<{ scope: string; message: string } | null>(null);
  const [nameRetry, setNameRetry] = useState(0);
  const nameScope = JSON.stringify([projectId, draft.factionEntryId]);

  useEffect(() => {
    if (!draft.factionEntryId || (!nameRefreshKey && !nameRetry)) return;
    const entryId = draft.factionEntryId;
    let cancelled = false;
    setNameError(null);
    void (async () => {
      try {
        const result = await novelWorldviewGet(entryId);
        if (cancelled) return;
        const entry = result?.entry;
        if (!entry || entry.id !== entryId || entry.projectId !== projectId || entry.kind !== "faction" || typeof entry.name !== "string") {
          throw new Error("读取结果不是当前项目的目标势力");
        }
        setCurrentName({ scope: nameScope, name: entry.name });
      } catch (cause) {
        if (!cancelled) setNameError({ scope: nameScope, message: errorText(cause) });
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, draft.factionEntryId, nameRefreshKey, nameRetry, nameScope]);

  async function load(scope: NonNullable<typeof request.current>, append: boolean) {
    if (scope.busy) return;
    scope.busy = true;
    setBusy(true); setError(null);
    try {
      const result = await novelWorldviewList(scope.projectId, "faction", scope.query || null, {
        limit: PAGE_LIMIT, offset: scope.offset, includeKindCounts: false,
      });
      if (request.current !== scope) return;
      if (!result || !Array.isArray(result.entries)) throw new Error("势力列表返回不完整");
      const candidates = result.entries.filter((row) => row.projectId === scope.projectId && row.kind === "faction");
      scope.offset += result.entries.length;
      setRows((previous) => append ? [...new Map([...previous, ...candidates].map((row) => [row.id, row])).values()] : candidates);
      setTotal(typeof result.filteredTotal === "number" ? result.filteredTotal : null);
      setHasMore(Boolean(result.truncated) && result.entries.length > 0);
    } catch (cause) {
      if (request.current === scope) setError(errorText(cause));
    } finally {
      scope.busy = false;
      if (request.current === scope) setBusy(false);
    }
  }

  useEffect(() => {
    setRows([]); setTotal(null); setHasMore(false); setError(null); setBusy(false);
    if (!open || disabled) { request.current = null; return; }
    const scope = { projectId, query: query.trim(), offset: 0, busy: false };
    request.current = scope;
    void load(scope, false);
    return () => { if (request.current === scope) request.current = null; };
  }, [projectId, open, query, retry, disabled]);

  const bound = Boolean(draft.factionEntryId);
  const displayName = currentName?.scope === nameScope ? currentName.name : draft.factionEntryName;
  const clear = () => setDraft((current) => ({ ...current, factionEntryId: null, factionEntryName: null }));
  return <section className="cp-field-stack" aria-label="人物势力关联">
    <div className="novel-meta" role="status">
      {bound ? `已关联势力：${displayName?.trim() || "名称暂未提供"}`
        : draft.factionEntryId === undefined ? "旧版记录未提供关联信息；当前仅展示阵营文字。" : "仅文本：未关联世界观势力。"}
    </div>
    {bound && nameError?.scope === nameScope && <LoadError message={`势力现名读取失败（仍显示上次读取的名称）：${nameError.message}`}
      onRetry={() => setNameRetry((value) => value + 1)} />}
    <p className="novel-meta">关联变更随人物保存；阵营 / 身份文字单独保留，势力改名不会解除已选关联。</p>
    <div className="novel-form-actions">
      <button type="button" className="novel-btn" disabled={disabled} aria-expanded={open}
        onClick={() => setOpen((value) => !value)}>{open ? "收起势力选择" : bound ? "更换关联势力" : "选择关联势力"}</button>
      {(bound || draft.factionEntryId === undefined) && <button type="button" className="novel-btn-ghost" disabled={disabled} onClick={clear}>
        {bound ? "解除势力关联" : "仅保留阵营文字"}
      </button>}
    </div>
    {open && <>
      <SearchField value={query} onChange={setQuery} ariaLabel="搜索可关联势力" placeholder="按势力名称或简介搜索…" disabled={disabled} />
      {busy && <p className="novel-meta" role="status">正在读取势力…</p>}
      {error && <LoadError message={`读取势力失败：${error}`} onRetry={() => {
        if (request.current && rows.length) void load(request.current, true);
        else setRetry((value) => value + 1);
      }} />}
      {!busy && !error && rows.length === 0 && <p className="novel-meta">没有匹配势力。可调整搜索，或先在世界观中新建势力。</p>}
      {rows.length > 0 && <div className="cp-faction-options" role="radiogroup" aria-label="可关联的势力">
        {rows.map((row) => <label key={row.id} className="cp-faction-option" data-faction-entry-id={row.id}>
          <input type="radio" name="character-faction-entry" checked={draft.factionEntryId === row.id} disabled={disabled}
            onFocus={event => {
              if (event.currentTarget.matches(":focus-visible")) event.currentTarget.closest("label")?.scrollIntoView?.({ block: "nearest" });
            }}
            onChange={() => setDraft((current) => ({ ...current, factionEntryId: row.id, factionEntryName: row.name }))} />
          <span><strong>{row.name || "未命名势力"}</strong><span className="novel-meta">{row.description.trim() || "未填写简介"}</span></span>
        </label>)}
      </div>}
      {rows.length > 0 && <p className="novel-meta">已加载 {rows.length}{total === null ? " 个候选" : ` / 共 ${total} 个候选`}</p>}
      {hasMore && <button type="button" className="novel-btn" disabled={disabled || busy} onClick={() => {
        if (request.current) void load(request.current, true);
      }}>加载更多势力</button>}
    </>}
  </section>;
}
