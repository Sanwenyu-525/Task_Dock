// 暂存架的空间占用与清理设置面板。
//
// 自动清理开关与保留天数由本面板直接读写设置（乐观更新、失败回滚），
// 主组件只负责把 stats / 预览结果 / 执行回调递进来。
import { useEffect, useState } from "react";
import { HardDrive, X } from "lucide-react";
import { formatBytes } from "../../lib/clipboardUi";
import { errorMessage } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";
import type { ShelfState } from "../../store/useShelfStore";
import type { CleanupPreview } from "./shelfWorkspaceText";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import Spinner from "../ui/Spinner";
export default function CleanupPanel({
  stats,
  preview,
  busy,
  onPreview,
  onRun,
  onClose,
  system,
}: {
  stats: ShelfState["stats"];
  preview: CleanupPreview | null;
  busy: boolean;
  onPreview: () => void;
  onRun: () => void;
  onClose: () => void;
  system: ShelfDependencies["system"];
}) {
  const showToast = useUiStore((s) => s.showToast);
  const [auto, setAuto] = useState<boolean | null>(null);
  const [days, setDays] = useState<number>(30);

  useEffect(() => {
    let alive = true;
    system
      .loadSettings()
      .then((settings) => {
        if (!alive) return;
        setAuto(settings.shelf_auto_cleanup_enabled ?? false);
        setDays(settings.shelf_retention_days ?? 30);
      })
      .catch(() => alive && setAuto(false));
    return () => {
      alive = false;
    };
  }, [system]);

  const setAutoCleanup = async (enabled: boolean) => {
    setAuto(enabled);
    try {
      await system.updateSettings({ shelf_auto_cleanup_enabled: enabled });
    } catch (e) {
      setAuto(!enabled);
      showToast(`保存自动清理设置失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const setRetention = async (d: number) => {
    const prev = days;
    setDays(d);
    try {
      await system.updateSettings({ shelf_retention_days: d });
    } catch (e) {
      setDays(prev);
      showToast(`保存保留天数失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  return (
    <div className="shelf-cleanup-panel" role="dialog" aria-label="空间占用与清理设置">
      <div className="shelf-cleanup-head">
        <HardDrive size={14} aria-hidden="true" /> 空间与清理
        <button type="button" className="icon-btn sm" aria-label="关闭清理设置" onClick={onClose}>
          <X size={12} aria-hidden="true" />
        </button>
      </div>
      {stats && (
        <ul className="shelf-cleanup-stats">
          <li>
            条目 {stats.total}（文件 {stats.file_count} · 图片 {stats.image_count} · 文件夹{" "}
            {stats.folder_count} · 链接 {stats.link_count} · 文本 {stats.text_count}）
          </li>
          <li>
            托管占用 {formatBytes(stats.managed_bytes)}（配额 {stats.quota_mb} MB）
          </li>
          <li>磁盘实际占用 {formatBytes(stats.disk_bytes)}</li>
        </ul>
      )}
      <label className="shelf-cleanup-row">
        <input
          type="checkbox"
          checked={auto ?? false}
          onChange={(e) => void setAutoCleanup(e.target.checked)}
        />
        启用自动过期清理（默认关闭；启用后每 1 小时检查一次）
      </label>
      <label className="shelf-cleanup-row">
        过期天数
        <input
          type="number"
          min={1}
          max={3650}
          className="input-embedded shelf-days-input"
          aria-label="过期天数"
          value={days}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && v >= 1 && v <= 3650) void setRetention(v);
          }}
        />
        （收藏、置顶、场景引用条目不自动清理）
      </label>
      <p className="shelf-cleanup-hint">
        「立即清理过期」会先预览并二次确认；只删除 Task Dock 托管的副本与暂存记录，不会删除你的原始文件。
      </p>
      <div className="shelf-cleanup-actions">
        <button type="button" className="btn sm" disabled={busy} onClick={onPreview}>
          预览可清理
        </button>
        <button type="button" className="btn sm danger" disabled={busy} onClick={onRun}>
          {busy ? <Spinner size={13} aria-hidden="true" /> : null}
          立即清理过期
        </button>
      </div>
      {preview && (
        <p className="shelf-cleanup-preview" role="status">
          可清理 {preview.candidates} 项，预计释放 {formatBytes(preview.freed_bytes)}
          {preview.skipped_protected > 0 &&
            `；${preview.skipped_protected} 项因收藏、置顶或场景引用被跳过`}
        </p>
      )}
    </div>
  );
}

