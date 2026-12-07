import { useEffect, useState } from "react";
import { Dialog, Select } from "../../../components/ui";
import { workspaceResourceList, type WorkspaceResourceLink, type WorkspaceResourcePage } from "../../../lib/bridge";
import { FileResearchNoteDialog } from "../../../workspace/FileResearchNoteDialog";
import type { FileResearchNoteResult } from "../../../workspace/fileResearchNoteApi";
import { ProjectResourceRows } from "../../../workspace/ProjectResourceRows";
import { errorText } from "./shared";
import "./bookResearchResources.css";

const PAGE_SIZE = 20;
const RESOURCE_TYPES = [{ value: "note", label: "笔记" }, { value: "artifact", label: "本地资料" }] as const;
type ResourceKind = typeof RESOURCE_TYPES[number]["value"];
type ReadResult = { page: WorkspaceResourcePage; error?: never } | { page?: never; error: string };
interface Props {
  projectId: string;
  projectName: string;
  open: boolean;
  archived?: boolean;
  onClose: () => void;
}

/** 打开后才读取本书关联；关闭或切书时卸载并作废在途结果。 */
export function BookResearchResources({ open, ...props }: Props) {
  return open ? <BookResearchResourcesDialog key={props.projectId} {...props} /> : null;
}

function BookResearchResourcesDialog({ projectId, projectName, archived = false, onClose }: Omit<Props, "open">) {
  const [kind, setKind] = useState<ResourceKind>("note");
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<ReadResult | null>(null);
  const [draftSource, setDraftSource] = useState<WorkspaceResourceLink | null>(null);
  const [saved, setSaved] = useState<FileResearchNoteResult | null>(null);

  useEffect(() => {
    let current = true;
    void workspaceResourceList(projectId, kind, offset, PAGE_SIZE).then((result) => {
      if (current) setRead({ page: { ...result,
        links: result.links.filter((link) => link.projectId === projectId && link.kind === kind) } });
    }, (error) => { if (current) setRead({ error: errorText(error) }); });
    return () => { current = false; };
  }, [projectId, kind, offset, attempt]);

  function changePage(next: number) {
    setRead(null);
    setOffset(next);
  }
  function refresh() {
    setRead(null);
    setAttempt((value) => value + 1);
  }

  function savedNote(result: FileResearchNoteResult) {
    setDraftSource(null);
    setSaved(result);
    setOffset(0);
    setKind("note");
    refresh();
  }

  const page = read?.page;
  const kindLabel = kind === "note" ? "笔记" : "本地资料";
  return (<>
    <Dialog open title="本书资料" size="lg" onClose={onClose}
      footer={<button type="button" className="btn primary" onClick={onClose}>回正文续写</button>}>
      <div className="book-research-resources" aria-busy={!read}>
        <p className="novel-meta">在《{projectName}》查阅原文，或从本地文档记录调研笔记。已有笔记和文件可在「项目设置 → 项目资源」关联。</p>
        {saved && <p role="status" className="novel-meta">已保存并关联「{saved.title}」。可在企划的「从本书笔记摘录」中使用。</p>}
        <div className="novel-form-actions">
          <Select<ResourceKind> value={kind} options={RESOURCE_TYPES} ariaLabel="资料类型" onChange={(value) => {
            if (value === kind) return;
            setRead(null); setOffset(0); setKind(value);
          }} />
          <button type="button" className="novel-btn-ghost" disabled={!read} onClick={refresh}>刷新本书资料</button>
        </div>
        {kind === "artifact" && <p className="novel-meta">本地文件和文件夹请在项目资源中通过选择器关联；文件可预览，文件夹可在文件工作区查看。</p>}
        {!read && <p className="novel-meta" role="status">正在读取本书{kindLabel}…</p>}
        {read?.error && <div className="novel-load-error" role="alert">
          <span>本书资料读取失败：{read.error}</span>
          <button type="button" className="novel-btn-ghost" onClick={refresh}>重试读取本书资料</button>
        </div>}
        {page?.links.length === 0 && <p className="novel-meta">{page.total === 0
          ? `本书还没有关联${kindLabel}。请到「项目设置 → 项目资源」关联后，再刷新此列表。`
          : "当前页没有可查阅的资料，可刷新列表或返回上一页。"}</p>}
        {page && <ProjectResourceRows key={`${kind}:${offset}:${attempt}`} projectId={projectId}
          links={page.links} archived={archived} withResearchOrigin onCreateResearchNote={setDraftSource}
          onNavigateAway={onClose} />}
        {page?.links.some((link) => !link.targetExists) && <p className="novel-meta">标为「当前不可用」的资料无法打开，请到项目资源中检查关联。</p>}
        {page && (offset > 0 || page.hasMore) && <div className="novel-form-actions" role="group" aria-label="本书资料分页">
          <button type="button" className="novel-btn-ghost" disabled={!offset} onClick={() => changePage(offset - PAGE_SIZE)}>上一页资料</button>
          <span className="novel-meta">第 {offset / PAGE_SIZE + 1} 页 · 共 {page.total} 条{kindLabel}</span>
          <button type="button" className="novel-btn-ghost" disabled={!page.hasMore} onClick={() => changePage(offset + PAGE_SIZE)}>下一页资料</button>
        </div>}
      </div>
    </Dialog>
    {draftSource && <FileResearchNoteDialog key={draftSource.id} link={draftSource} archived={archived}
      onClose={() => setDraftSource(null)} onSaved={savedNote} />}
  </>);
}
