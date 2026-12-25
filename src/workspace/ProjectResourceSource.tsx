import { lazy, Suspense, useEffect, useState } from "react";
import { Dialog } from "../components/ui";
import type { PreviewRequest } from "../components/files/QuickPreviewDialog";
import { fsStat, type FsStat, type WorkspaceResourceLink } from "../lib/bridge";
import { errorMessage, invokeCommand } from "../lib/errors";
import { basename, parentOf, samePath } from "../lib/filesWorkspace/pathUtils";
import { openDirInFilesWorkspace, revealFileInFilesWorkspace } from "../services/filesWorkspace/reveal";
import { FileResearchOrigin } from "./FileResearchOrigin";
import "./projectResourceSource.css";

const QuickPreviewDialog = lazy(() => import("../components/files/QuickPreviewDialog"));

type Note = { id: string; title: string; content: string };
type Source = { kind: "note"; note: Note } | { kind: "file"; request: PreviewRequest }
  | { kind: "location"; stat: FsStat };

async function loadSource(kind: WorkspaceResourceLink["kind"], target: string): Promise<Source> {
  if (kind === "note") {
    const note = await invokeCommand<Note>("notes_get", { id: target });
    if (note.id !== target) throw new Error("原笔记的身份与项目关联不一致");
    return { kind: "note", note };
  }
  const stat = (await fsStat([target])).find((entry) => samePath(entry.path, target));
  if (!stat?.exists || stat.kind === "missing") throw new Error("这条资料的路径当前不可用");
  if (stat.kind !== "file") return { kind: "location", stat };

  const name = basename(stat.path);
  const dot = name.lastIndexOf(".");
  return {
    kind: "file",
    request: {
      requestId: crypto.randomUUID(), paneId: "project-resource", path: stat.path,
      dir: parentOf(stat.path) ?? "",
      entries: [{
        name, kind: "file", ext: dot > 0 ? name.slice(dot + 1).toLowerCase() : "",
        size: stat.size, modifiedMs: stat.modifiedMs, hidden: stat.hidden, category: "",
      }],
    },
  };
}

export function ProjectResourceSource({ link, onClose, onNavigateAway, withResearchOrigin }: {
  link: WorkspaceResourceLink;
  onClose: () => void;
  onNavigateAway?: () => void;
  withResearchOrigin?: boolean;
}) {
  const [loaded, setLoaded] = useState<Source | null>(null);
  const [readError, setReadError] = useState("");
  const [navigationError, setNavigationError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [origin, setOrigin] = useState<WorkspaceResourceLink | null>(null);
  const { kind, target } = link;
  const label = link.label || target;
  const isNote = kind === "note";
  const title = isNote ? `原笔记 ${label}` : `项目资料 ${label}`;

  useEffect(() => {
    let current = true;
    void loadSource(kind, target).then((value) => {
      if (current) setLoaded(value);
    }, (error) => {
      if (current) setReadError(errorMessage(error));
    });
    return () => { current = false; };
  }, [kind, target, attempt]);

  const loading = <p role="status">正在读取资料…</p>;
  if (loaded?.kind === "file") {
    return (
      <Suspense fallback={<Dialog open title={title} onClose={onClose}>{loading}</Dialog>}>
        <QuickPreviewDialog request={loaded.request} onClose={onClose} />
      </Suspense>
    );
  }

  function showLocation(stat: FsStat) {
    const result = stat.kind === "dir" ? openDirInFilesWorkspace(stat.path)
      : revealFileInFilesWorkspace(stat.path);
    if (result.ok || result.reason === "tab-pending") {
      onClose();
      onNavigateAway?.();
    } else setNavigationError("无法在文件工作区定位这条资料");
  }

  return (<>
    <Dialog open title={title} onClose={onClose} size="lg"
      footer={<button type="button" className="btn" onClick={onClose}>返回资料列表</button>}>
      {readError ? (
        <>
          <p role="alert">{readError}</p>
          <button type="button" className="btn" onClick={() => {
            setReadError("");
            setAttempt((value) => value + 1);
          }}>重试读取</button>
        </>
      ) : !loaded ? loading : loaded.kind === "note" ? (
        <>
          {loaded.note.title && loaded.note.title !== label && <p>当前标题 {loaded.note.title}</p>}
          {withResearchOrigin && <FileResearchOrigin projectId={link.projectId} noteId={loaded.note.id} onOpen={setOrigin} />}
          {loaded.note.content ? (
            <textarea className="input project-resource-note-content" aria-label="笔记原文" rows={12}
              readOnly value={loaded.note.content} />
          ) : <p>这条笔记没有正文</p>}
        </>
      ) : (
        <>
          <p>{loaded.stat.path}</p>
          <button type="button" className="btn" onClick={() => showLocation(loaded.stat)}>在文件工作区查看</button>
          {navigationError && <p role="alert">{navigationError}</p>}
        </>
      )}
    </Dialog>
    {origin && <ProjectResourceSource key={origin.id} link={origin} onClose={() => setOrigin(null)}
      onNavigateAway={() => { onClose(); onNavigateAway?.(); }} />}
  </>);
}
