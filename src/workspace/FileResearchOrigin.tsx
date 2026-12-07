import { useEffect, useState } from "react";
import type { WorkspaceResourceLink } from "../lib/bridge";
import { normalizeError } from "../lib/errors";
import { readFileResearchNoteSource, type FileResearchNoteSource } from "./fileResearchNoteApi";

export function FileResearchOrigin({ projectId, noteId, onOpen }: {
  projectId: string;
  noteId: string;
  onOpen: (link: WorkspaceResourceLink) => void;
}) {
  const [source, setSource] = useState<FileResearchNoteSource | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    void readFileResearchNoteSource(projectId, noteId).then((result) => {
      if (current) setSource(result);
    }, (cause) => {
      const failure = normalizeError(cause);
      if (current && failure.code !== "UNSUPPORTED" && !/command .+ not found/i.test(String(cause))) {
        setError(failure.message);
      }
    });
    return () => { current = false; };
  }, [projectId, noteId, attempt]);

  if (error) return <p className="ws-meta" role="alert">原件信息读取失败：{error}{" "}
    <button type="button" className="ws-btn ws-btn-quiet" onClick={() => {
      setError("");
      setAttempt((value) => value + 1);
    }}>重试读取原件信息</button>
  </p>;
  if (!source) return null;

  const link = source.sourceLink;
  const available = link?.projectId === projectId && link.kind === "artifact" && link.targetExists;
  return <div className="ws-meta">
    <span>调研原件：{source.sourceLabel}</span>{" "}
    {available
      ? <button type="button" className="ws-btn ws-btn-quiet" onClick={() => onOpen(link)}>查看原文件</button>
      : <span>当前不可用</span>}
  </div>;
}
