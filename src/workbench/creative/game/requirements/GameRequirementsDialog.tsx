import { useEffect, useRef, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { ConfirmDialog, Dialog } from "../../../../components/ui";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import type { CreativeModuleId } from "../../types";
import GameContentDialog from "../GameContentDialog";
import { createRequirement, getRequirement, linkRequirement, listRequirements, REQUIREMENT_PAGE_SIZE, requirementKinds,
  requirementStatus, unlinkRequirement, updateRequirement, type GameRequirement, type RequirementDetail,
  type RequirementDraft, type RequirementKind, type RequirementTarget } from "./api";
import RequirementForm from "./RequirementForm";
import RequirementLinkPicker from "./RequirementLinkPicker";
import RequirementTargetDetail from "./RequirementTargetDetail";
import "./requirements.css";

export interface GameRequirementsDialogProps {
  projectId: string;
  archived: boolean;
  onClose: () => void;
  onSwitchModule: (id: CreativeModuleId) => void;
}

function RequirementsWorkspace({ projectId, archived, onClose, onSwitchModule }: GameRequirementsDialogProps) {
  const [rows, setRows] = useState<GameRequirement[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState<RequirementDetail | null>(null);
  const [readOnly, setReadOnly] = useState(archived);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [editor, setEditor] = useState<"new" | GameRequirement | null>(null);
  const [busy, setBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
  const [picker, setPicker] = useState<RequirementKind | null>(null);
  const [preview, setPreview] = useState<RequirementTarget | null>(null);
  const [designOpen, setDesignOpen] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [query, setQuery] = useState("");
  const alive = useRef(true);
  const lock = useRef(false);
  const detailSeq = useRef(0);
  const createdSelection = useRef<string | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);

  function focusSelectedRequirement() {
    const row = selectedRow.current;
    if (row && !row.disabled) row.focus();
    else filterInput.current?.focus();
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    let redirecting = false;
    listRequirements(projectId, offset).then((page) => {
      if (!active) return;
      setReadOnly(page.readOnly);
      if (offset > 0 && offset >= page.total) {
        // A refresh can follow external deletions. Do not publish an invalid page.
        redirecting = true;
        setOffset(Math.floor(Math.max(0, page.total - 1) / REQUIREMENT_PAGE_SIZE) * REQUIREMENT_PAGE_SIZE);
        return;
      }
      setRows(page.requirements); setTotal(page.total);
      const createdId = createdSelection.current;
      createdSelection.current = null;
      setSelected((current) => {
        const preferredId = createdId ?? current;
        return page.requirements.some((row) => row.id === preferredId) ? preferredId : page.requirements[0]?.id ?? "";
      });
    }).catch((cause) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active && !redirecting) setLoading(false); });
    return () => { active = false; };
  }, [projectId, offset, attempt]);
  useEffect(() => {
    const request = ++detailSeq.current;
    let active = true;
    setDetail(null); setDetailError("");
    if (!selected) {
      setDetailLoading(false);
      return () => { active = false; };
    }
    setDetailLoading(true);
    getRequirement(projectId, selected).then((next) => {
      if (active && request === detailSeq.current) setDetail(next);
    }).catch((cause) => { if (active) setDetailError(errorMessage(cause)); })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [projectId, selected, attempt]);
  const isReadOnly = archived || readOnly || detail?.readOnly === true;
  const canWrite = !isReadOnly && !loading && !error;
  useEffect(() => {
    if (!isReadOnly || !picker) return;
    setPicker(null);
    // Read-only mode removes the opener, so the shared dialog cannot restore it.
    detailHeading.current?.focus();
  }, [isReadOnly, picker]);
  const reload = () => setAttempt((n) => n + 1);
  function accept(next: RequirementDetail) {
    if (next.requirement.projectId !== projectId) throw new Error("需求记录不属于当前项目");
    if (!alive.current) return;
    setDetail(next); setSelected(next.requirement.id);
    setReadOnly(next.readOnly);
    setRows((current) => current.some((row) => row.id === next.requirement.id)
      ? current.map((row) => row.id === next.requirement.id ? next.requirement : row)
      : [next.requirement, ...current].slice(0, REQUIREMENT_PAGE_SIZE));
  }
  async function save(draft: RequirementDraft) {
    if (!editor || lock.current || !canWrite) return;
    lock.current = true; setBusy(true); setEditError("");
    try {
      const next = editor === "new" ? await createRequirement(projectId, draft)
        : await updateRequirement(projectId, editor.id, editor.revision, draft);
      if (!alive.current) return;
      if (editor === "new") {
        if (next.requirement.projectId !== projectId) throw new Error("需求记录不属于当前项目");
        // 新记录的位置由服务端排序决定，不能插进当前页或只改总数。
        createdSelection.current = next.requirement.id;
        setReadOnly(next.readOnly);
        setSelected("");
        setQuery("");
        setLoading(true);
        setOffset(0);
        reload();
      } else {
        accept(next);
      }
      setEditor(null);
      setNotice(editor === "new" ? "玩家需求已创建，可以继续关联设计与交付依据。" : "需求已保存。");
    } catch (cause) { if (alive.current) setEditError(errorMessage(cause)); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  async function changeLink(kind: RequirementKind, targetId: string, remove = false) {
    if (!detail || lock.current || !canWrite) return;
    lock.current = true; setBusy(true); setEditError("");
    try {
      const next = await (remove ? unlinkRequirement : linkRequirement)(projectId, detail.requirement.id, kind, targetId);
      accept(next);
      if (alive.current) { setPicker(null); setNotice(remove ? "已解除关联，原记录保留。" : "关联已保存，可点击记录查看具体内容。"); }
    } catch (cause) { if (alive.current) setEditError(errorMessage(cause)); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  function openSource(kind: RequirementKind) {
    setPicker(null);
    if (kind === "design_version") setDesignOpen(true);
    else { onClose(); onSwitchModule(kind === "workspace_item" ? "items" : kind === "test" ? "builds" : "gameLifecycle"); }
  }
  const current = detail?.requirement;
  const visible = rows.filter((row) => `${row.title} ${row.problem} ${row.goal}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return <Dialog open title="玩家需求分析" size="lg" panelClassName="gr-dialog" dismissOnScrim={false}
    onClose={() => { if (!busy) { if (editor) setDiscard(true); else onClose(); } }}>
    <div className="gr-toolbar"><p>从玩家问题出发，核对设计、制作、测试与最终发行依据。</p>
      <div className="gr-actions"><button className="ws-btn ws-btn-quiet" disabled={loading || busy || !!editor} onClick={reload}>
        <RefreshCw size={14} /> 刷新需求</button>
      {canWrite && <button className="ws-btn ws-btn-primary" disabled={busy || !!editor} onClick={() => { setEditor("new"); setEditError(""); }}>
        <Plus size={14} /> 新建玩家需求</button>}</div></div>
    {isReadOnly && <p className="gr-muted">项目已归档或停止运营，玩家需求与关联内容只读。</p>}
    {notice && <p className="gr-success" role="status">{notice}</p>}
    {error && <p className="gr-error" role="alert">需求列表读取失败：{error}<button className="ws-btn" onClick={reload}>重新读取</button></p>}
    {editor ? <section aria-label={editor === "new" ? "新建玩家需求" : "编辑玩家需求"} className="gr-editor">
      <h3>{editor === "new" ? "新建玩家需求" : `编辑：${editor.title}`}</h3>
      <RequirementForm key={editor === "new" ? "new" : editor.id} initial={editor === "new" ? undefined : editor}
        busy={busy || !canWrite} error={editError} onSave={save} onCancel={() => setEditor(null)} />
    </section> : loading ? <p role="status">正在读取玩家需求…</p> : !error && !total ? <div className="gr-empty">
      <h3>先写清玩家需要什么</h3><p>记录玩家问题、目标体验与可检查的验收标准，再逐步关联实际工作成果。</p>
      {canWrite && <button className="ws-btn ws-btn-primary" onClick={() => setEditor("new")}>创建第一条玩家需求</button>}
    </div> : !error && <div className="gr-layout">
      <aside className="gr-list" aria-label="玩家需求清单">
        <label className="gr-filter">筛选本页需求<input ref={filterInput} className="ws-input" value={query} placeholder="搜索标题、问题或目标"
          onChange={(event) => setQuery(event.target.value)} /></label>
        <span className="gr-muted">共 {total} 条需求</span>
        {!detailLoading && !detailError && current?.id === selected &&
          <button type="button" className="ws-btn ws-btn-quiet gr-detail-jump"
            onClick={() => detailHeading.current?.focus()}>跳到当前需求详情</button>}
        {visible.length > 0 ? <div className="gr-results" role="group" aria-label="本页需求结果">
          {visible.map((row) => <button type="button" className="gr-list-row" key={row.id} aria-label={`查看需求：${row.title}`}
            ref={selected === row.id ? selectedRow : undefined}
            aria-pressed={selected === row.id} disabled={busy} onClick={() => { setSelected(row.id); setEditError(""); }}>
            <strong>{row.title}</strong><span>{row.problem}</span></button>)}
        </div> : <p className="gr-muted">本页没有匹配的需求。</p>}
        {total > REQUIREMENT_PAGE_SIZE && <nav className="gr-actions" aria-label="玩家需求分页">
          <button className="ws-btn" disabled={!offset || busy} onClick={() => setOffset((n) => n - REQUIREMENT_PAGE_SIZE)}>上一页</button>
          <span>{offset + 1}–{Math.min(offset + REQUIREMENT_PAGE_SIZE, total)}</span>
          <button className="ws-btn" disabled={offset + REQUIREMENT_PAGE_SIZE >= total || busy} onClick={() => setOffset((n) => n + REQUIREMENT_PAGE_SIZE)}>下一页</button>
        </nav>}
      </aside>
      <section className="gr-detail" aria-label="玩家需求详情">
        {detailLoading ? <p role="status">正在读取需求详情…</p> : detailError ? <p className="gr-error" role="alert">
          {detailError}<button className="ws-btn" onClick={reload}>重新读取</button></p> : current && <>
          <div className="gr-section-head"><h2 ref={detailHeading} tabIndex={-1}>{current.title}</h2>
            <button type="button" className="ws-btn ws-btn-quiet gr-detail-return"
              onClick={focusSelectedRequirement}>返回所选需求</button>{canWrite && <button className="ws-btn" disabled={busy}
            onClick={() => { setEditor(current); setEditError(""); }}>编辑需求</button>}</div>
          <p className="gr-muted">最近更新 {formatLocalizedDateTime(current.updatedAt)}</p>
          <dl className="gr-definition"><div><dt>玩家问题</dt><dd>{current.problem}</dd></div>
            <div><dt>目标体验</dt><dd>{current.goal}</dd></div></dl>
          <h3>验收标准</h3><ol className="gr-criteria">{current.acceptanceCriteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
          <div className="gr-section-head"><h3>需求覆盖与交付依据</h3></div>
          <p className="gr-muted">关联记录供逐项核对；记录齐全不代表需求已经验收通过。</p>
          {editError && !picker && <p className="gr-error" role="alert">{editError}</p>}
          {requirementKinds.map((category) => {
            const links = detail.links.filter((link) => link.kind === category.kind);
            return <section className="gr-links" key={category.kind} aria-label={category.label}>
              <div className="gr-section-head"><h4>{category.label}</h4>{canWrite && <button className="ws-btn ws-btn-quiet" disabled={busy}
                onClick={() => { setPicker(category.kind); setEditError(""); }}>{category.action}</button>}</div>
              {links.length ? <ul>{links.map((link) => <li key={link.targetId}>
                <button className="gr-linked-title" onClick={() => setPreview(link.target)}>{link.target.title}</button>
                <span className="gr-badge" data-status={link.target.status}>{requirementStatus(link.target.status)}</span>
                {link.target.details.filter((field) => category.kind === "release_receipt"
                  ? field.label === "发行版本" || field.label === "发行渠道"
                  : category.kind === "test" && field.label === "构建目标").map((field) =>
                  <span className="gr-muted" key={field.label}>{field.label}：{field.value || "未记录"}</span>)}
                {!link.target.valid && <p className="gr-error">{link.target.invalidReason || "来源已失效，请重新核对。"}</p>}
                {canWrite && <button className="ws-btn ws-btn-quiet" disabled={busy} aria-label={`解除关联：${link.target.title}`}
                  onClick={() => void changeLink(category.kind, link.targetId, true)}>解除关联</button>}
              </li>)}</ul> : <p className="gr-muted">{category.empty}</p>}
              {category.kind === "test" && links.some((link) => link.target.status === "failed") &&
                <p className="gr-error">关联测试存在失败结果，请打开记录核对实际表现与验收标准。</p>}
              {canWrite && !links.length && <button className="ws-btn ws-btn-quiet" onClick={() => openSource(category.kind)}>
                {category.kind === "design_version" ? "前往内容设计" : category.kind === "workspace_item" ? "前往制作事项" : category.kind === "test" ? "前往构建与测试" : "前往研发生命周期"}</button>}
            </section>;
          })}
        </>}
      </section>
    </div>}
    {!isReadOnly && picker && detail && <RequirementLinkPicker key={picker} projectId={projectId} kind={picker}
      linkedIds={detail.links.filter((link) => link.kind === picker).map((link) => link.targetId)} busy={busy || !canWrite}
      error={editError} onChoose={(targetId) => void changeLink(picker, targetId)} onClose={() => setPicker(null)} onCreateSource={() => openSource(picker)} />}
    {preview && <RequirementTargetDetail target={preview} onClose={() => setPreview(null)} />}
    {designOpen && <GameContentDialog open projectId={projectId} archived={archived || readOnly} initialView="design" onClose={() => setDesignOpen(false)} />}
    <ConfirmDialog open={discard} title="放弃未保存的需求？" detail="本次输入尚未保存。关闭后将丢失这些输入。"
      confirmLabel="放弃并关闭" onConfirm={onClose} onCancel={() => setDiscard(false)} />
  </Dialog>;
}

export default function GameRequirementsDialog(props: GameRequirementsDialogProps) {
  return <RequirementsWorkspace key={props.projectId} {...props} />;
}
