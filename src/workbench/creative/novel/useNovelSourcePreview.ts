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
  setError: (value: string | null) => void;
  onLoaded: (preview: NovelSourceFilePreview) => void;
}

export function useNovelSourcePreview({ open, projectId, activeRootId, files, setError, onLoaded }: Params) {
  const [preview, setPreview] = useState<NovelSourceFilePreview | null>(null);
  const [previewRequest, setPreviewRequest] = useState<{ id: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewRevision, setPreviewRevision] = useState(0);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  const fileToPreview = files.find((file) => file.id === previewRequest?.id && file.rootId === activeRootId
    && file.projectId === projectId && canChooseSourceFile(file.parseStatus, "chapter_files"));
  const previewId = fileToPreview?.id;
  const previewHash = fileToPreview?.contentHash;
  useEffect(() => {
    setPreview(null);
    if (!open || !previewId) {
      setPreviewBusy(false);
      return;
    }
    let active = true;
    setPreviewBusy(true);
    setError(null);
    void novelSourceFilePreview(projectId, previewId).then(
      (value) => {
        if (!active) return;
        onLoadedRef.current(value);
        setPreview(value);
      },
      (err) => { if (active) setError(errorMessage(err)); },
    ).finally(() => { if (active) setPreviewBusy(false); });
    return () => { active = false; };
    // onLoaded 走 ref，避免调用方回调身份变化导致重复请求预览。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, open, previewRequest, previewId, previewHash, previewRevision]);

  return {
    preview,
    setPreview: setPreview as Dispatch<SetStateAction<NovelSourceFilePreview | null>>,
    previewBusy,
    openPreview: (file: NovelSourceFile) => setPreviewRequest({ id: file.id }),
    reloadPreview: () => setPreviewRevision((value) => value + 1),
    resetPreviewRequest: () => setPreviewRequest(null),
  };
}