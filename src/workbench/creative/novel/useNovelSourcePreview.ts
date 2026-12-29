//! 外部资料预览的读取与失效重载；从 useNovelSources 拆出的独立职责。

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { novelSourceFilePreview } from "../../../lib/novelSources";
import type {
  NovelSourceFile,
  NovelSourceFilePreview,
} from "../../../lib/contracts/models/novel-sources";
import { errorMessage } from "../../../lib/errors";
import { canChooseSourceFile } from "./novelSourcesShared";

interface Params {
  open: boolean;
  projectId: string;
  activeRootId: string | null;
  files: NovelSourceFile[];
  onLoaded: (preview: NovelSourceFilePreview) => void;
}

export function useNovelSourcePreview({ open, projectId, activeRootId, files, onLoaded }: Params) {
  const [preview, setPreview] = useState<NovelSourceFilePreview | null>(null);
  const [error, setError] = useState<{scope:object;message:string} | null>(null);
  const owner = useRef<object | null>(null);
  const [previewRequest, setPreviewRequest] = useState<{ id: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewRevision, setPreviewRevision] = useState(0);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  const fileToPreview = files.find((file) => file.id === previewRequest?.id && file.rootId === activeRootId
    && file.projectId === projectId && canChooseSourceFile(file.parseStatus, "chapter_files"));
  const previewId = fileToPreview?.id;
  const previewHash = fileToPreview?.contentHash;
  const key=JSON.stringify([open,projectId,activeRootId,previewId,previewHash,previewRevision]);
  const viewScope=useRef({key,request:previewRequest});
  if (viewScope.current.key !== key || viewScope.current.request !== previewRequest) viewScope.current={key,request:previewRequest};
  const scope=viewScope.current;
  useEffect(() => {
    owner.current=null; setPreview(null); setError(null);
    if (!open || !previewId) {
      setPreviewBusy(false);
      return;
    }
    let active = true;
    const current=()=>active && viewScope.current===scope;
    setPreviewBusy(true);
    void novelSourceFilePreview(projectId, previewId).then(value=>{
      if (!current()) return;
      if (value.file?.id !== previewId || value.file.projectId !== projectId || value.file.rootId !== activeRootId ||
          (previewHash && value.file.contentHash !== previewHash)) {
        throw new Error("文件预览与当前来源或内容版本不一致，请重新读取。");
      }
      onLoadedRef.current(value);
      owner.current=scope;
      setPreview(value);
    }).catch(err=>{
      if (current()) setError({scope,message:errorMessage(err)});
    }).finally(() => { if (current()) setPreviewBusy(false); });
    return () => { active = false; };
    // onLoaded 走 ref，避免调用方回调身份变化导致重复请求预览。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, projectId, open, activeRootId, previewId, previewHash]);

  return {
    preview:owner.current===scope ? preview : null,
    previewError:error?.scope===scope ? error.message : null,
    setPreview: setPreview as Dispatch<SetStateAction<NovelSourceFilePreview | null>>,
    previewBusy,
    openPreview: (file: NovelSourceFile) => setPreviewRequest({ id: file.id }),
    reloadPreview: () => setPreviewRevision((value) => value + 1),
    resetPreviewRequest: () => setPreviewRequest(null),
  };
}