//! 从 ClipboardItemDetail 拆出的文件路径分区：路径清单、状态徽标、行内打开/定位/复制，
//! 以及单文件顶部操作。打开与定位命令由主组件动作分发；状态判定与主组件同一口径。
//! 本分区不自行查询路径状态。

import { CircleCheck, Copy, FileText, FolderOpen, Search } from "lucide-react";
import { copyText } from "../../lib/clipboard";
import { fileBaseName } from "../../lib/clipboardUi";
import { useUiStore } from "../../store/useUiStore";
import { PATH_STATE_META, type PathState } from "./ClipboardItemDetail.helpers";

interface PathBlockProps {
  files: string[];
  pathStateOf: (path: string) => PathState;
  pathCheckFailed: boolean;
  pathCheckBusy: boolean;
  onOpenFile: (path: string) => void;
  onRevealFile: (path: string) => void;
}

export default function PathBlock({
  files,
  pathStateOf,
  pathCheckFailed,
  pathCheckBusy,
  onOpenFile,
  onRevealFile,
}: PathBlockProps) {
  const showToast = useUiStore((s) => s.showToast);

  return (
    <div className="clip-path-block">
      <div className="clip-block-head">
        <span>文件路径（{files.length}）</span>
        <div className="clip-block-head-actions">
          <button
            className="btn sm"
            onClick={async () => {
              const ok = await copyText(files.join("\n"));
              showToast(ok ? "路径已复制" : "复制失败", { kind: ok ? "success" : "error" });
            }}
          >
            <Copy size={11} /> 复制路径
          </button>
          {files.length === 1 && (() => {
            // 与行内按钮同一判定：只有确认存在才放行，未确认/失败一律禁用
            const st = pathStateOf(files[0]);
            const canOpen = st === "ok";
            const why = PATH_STATE_META[st].label;
            return (
              <>
                <button
                  className="btn sm"
                  onClick={() => void onOpenFile(files[0])}
                  disabled={!canOpen}
                  data-tip={canOpen ? undefined : `文件状态：${why}，暂不可打开`}
                >
                  <FolderOpen size={11} /> 打开文件
                </button>
                <button
                  className="btn sm"
                  onClick={() => void onRevealFile(files[0])}
                  disabled={!canOpen}
                  data-tip={canOpen ? undefined : `文件状态：${why}，暂不可定位`}
                >
                  <Search size={11} /> 资源管理器定位
                </button>
              </>
            );
          })()}
        </div>
      </div>
      <ul className="clip-path-list">
        {files.slice(0, 200).map((p) => {
          const st = pathStateOf(p);
          const meta = PATH_STATE_META[st];
          return (
            <li key={p} className={`clip-path-row is-${meta.cls}`} title={p}>
              <FileText size={11} />
              <span className="clip-path-name">{fileBaseName(p)}</span>
              <span className="clip-path-full">{p}</span>
              <span className={`clip-path-state ${meta.cls}`} title={meta.label}>
                <CircleCheck size={11} aria-hidden="true" />
                {meta.label}
              </span>
              <span className="clip-path-actions">
                <button
                  className="icon-btn sm"
                  data-tip="打开文件"
                  aria-label={`打开 ${fileBaseName(p)}`}
                  disabled={st !== "ok"}
                  onClick={() => void onOpenFile(p)}
                >
                  <FolderOpen size={11} />
                </button>
                <button
                  className="icon-btn sm"
                  data-tip="资源管理器定位"
                  aria-label={`定位 ${fileBaseName(p)}`}
                  disabled={st !== "ok"}
                  onClick={() => void onRevealFile(p)}
                >
                  <Search size={11} />
                </button>
                <button
                  className="icon-btn sm"
                  data-tip="复制路径"
                  aria-label={`复制路径 ${fileBaseName(p)}`}
                  onClick={async () => {
                    const ok = await copyText(p);
                    showToast(ok ? "路径已复制" : "复制失败", { kind: ok ? "success" : "error" });
                  }}
                >
                  <Copy size={11} />
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {pathCheckFailed && (
        <div className="clip-hint">
          {pathCheckBusy
            ? "文件状态查询任务较多（后台繁忙），无法确认路径是否仍存在；打开与定位已暂时禁用，稍后返回重新进入可再试一次。"
            : "文件状态查询失败，无法确认路径是否仍存在；打开与定位已暂时禁用，返回后重新进入可再试一次。"}
        </div>
      )}
      <div className="clip-hint">
        打开使用系统文件关联程序；文件被移动或删除后将无法打开，粘贴也可能缺失。
      </div>
    </div>
  );
}
