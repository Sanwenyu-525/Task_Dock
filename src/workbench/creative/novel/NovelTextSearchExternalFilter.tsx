import { useEffect, useId, useState } from "react";
import { Select } from "../../../components/ui";
import type { NovelSourceRoot } from "../../../lib/bridge";
import { novelSourceRootList } from "../../../lib/novelSources";
import { sourceFolderLabel } from "./novelSourcesShared";
import { errorText } from "./shared";

/** 只在外部范围读取本书目录；离开范围、切书和卸载都会作废旧读取。 */
export function useNovelTextSearchRoots(projectId: string, active: boolean) {
  const [roots, setRoots] = useState<NovelSourceRoot[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    setStatus("loading");
    setError("");
    void novelSourceRootList(projectId).then(result => {
      if (disposed) return;
      setRoots(result.items.filter(root => root.projectId === projectId && root.enabled));
      setStatus("ready");
    }).catch(cause => {
      if (disposed) return;
      setError(errorText(cause));
      setStatus("error");
    });
    return () => { disposed = true; };
  }, [projectId, active, revision]);
  return { roots, status, error, reload: () => setRevision(value => value + 1) };
}

type RootState = ReturnType<typeof useNovelTextSearchRoots>;

export function NovelTextSearchExternalFilter({ state, value, disabled, onChange, onOpenSources }: {
  state: RootState;
  value: string | undefined;
  disabled: boolean;
  onChange: (value: string | undefined) => void;
  onOpenSources?: () => void;
}) {
  const id = useId();
  const statusId = useId();
  const selected = state.roots.find(root => root.id === value);
  const invalid = state.status === "ready" && !!value && !selected;
  const roots = state.roots.map(root => {
    const path = sourceFolderLabel(root.folderPath);
    return { id: root.id, path, name: path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path };
  });
  const options = [
    { value: "", label: "本书全部启用目录" },
    ...(invalid ? [{ value: value!, label: "已失效的外部目录", disabled: true }] : []),
    ...roots.map(root => ({ value: root.id, label: roots.some(other => other.id !== root.id && other.name === root.name)
      ? `${root.name}（${root.path}）` : root.name })),
  ];
  const hint = state.status === "loading" ? "正在读取本书外部资料目录…"
    : state.status === "error" ? `目录加载失败：${state.error}。请重试，或前往外部资料检查目录。`
    : !state.roots.length ? "尚未启用外部资料目录。请先添加或启用目录并扫描，再搜索 TXT / Markdown 原文。"
    : invalid ? "所选目录已删除或停用，请选择其他目录，或改为本书全部启用目录。"
    : selected ? `当前目录：${sourceFolderLabel(selected.folderPath)}` : `搜索本书 ${state.roots.length} 个启用目录中已扫描的 TXT / Markdown 原文。`;
  return <div className="novel-text-search-filter" role="group" aria-label="外部文件目录筛选" aria-describedby={statusId}>
    <label htmlFor={id}>外部文件目录</label>
    <div className="novel-text-search-filter-controls">
      <Select id={id} ariaLabel="外部文件目录" block value={value ?? ""} options={options}
        disabled={disabled || state.status !== "ready" || !state.roots.length}
        onChange={rootId => onChange(rootId || undefined)} />
      <button type="button" className="ws-btn" disabled={disabled || state.status === "loading"}
        onClick={state.reload}>刷新目录</button>
      {onOpenSources && <button type="button" className="ws-btn" disabled={disabled}
        onClick={onOpenSources}>管理外部资料</button>}
    </div>
    <p id={statusId} role="status" className={state.status === "error" || invalid ? "novel-text-search-error" : "novel-meta"}>{hint}</p>
    <p className="novel-meta">新增或变更文件后，请在外部资料中扫描。扫描后仍找不到时，可重新核验目录。</p>
  </div>;
}
