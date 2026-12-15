//! 手机互传面板（胶囊内）。
//!
//! 定位：胶囊只回答「现在能不能传、最近传了什么」，配对/扫码/投屏/虚拟屏这些
//! 带流程的动作留在完整页（`/mobile`）。所以这里是**只读摘要 + 一个出口**，
//! 不复制 `MobileSyncSection` 的状态机，也不新开轮询——
//! 面板打开时拉一次 `mobile_sync_status` + `mobile_file_list`，关闭即丢。
//!
//! 真实性约束：
//! - 服务未运行就显示「未运行」，不把 `running=false` 说成「等待连接」；
//! - 读取失败显示错误态 + 重试 + 完整页出口，绝不伪装成「还没有配对的手机」；
//! - 只列 `to_desktop` 且 `ready` 的接收文件（`pending/failed` 不是「最近收到」）。

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, RefreshCw, Smartphone } from "lucide-react";
import {
  mobileFileList,
  mobileSyncStatus,
  type MobileFile,
  type MobileSyncStatus,
} from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { EmptyState, PanelHead } from "./PanelKit";
import { openWorkbenchTarget } from "./actions";

/** 面板里最多列几台设备 / 几个文件：面板 440 高，再多只能滚动。 */
const MAX_DEVICES = 3;
const MAX_FILES = 4;

export default function MobileLite() {
  const { t } = useLocale();
  const [status, setStatus] = useState<MobileSyncStatus | null>(null);
  const [files, setFiles] = useState<MobileFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextStatus, nextFiles] = await Promise.all([mobileSyncStatus(), mobileFileList()]);
      setStatus(nextStatus);
      setFiles(nextFiles);
    } catch (e) {
      // 后端未就绪（例如 Web 预览/单测环境）也要如实说「读取失败」，不显示空态。
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const devices = useMemo(() => status?.devices?.slice(0, MAX_DEVICES) ?? [], [status]);
  const received = useMemo(
    () =>
      files
        .filter((f) => f.direction === "to_desktop" && f.status === "ready")
        .sort((a, b) => (b.completed_at ?? b.updated_at).localeCompare(a.completed_at ?? a.updated_at))
        .slice(0, MAX_FILES),
    [files],
  );

  const openFull = () => {
    void openWorkbenchTarget({ tab: "mobile" });
  };

  const sub = error
    ? t("capsule.mobile.subError")
    : loading
      ? t("capsule.mobile.loading")
      : status
        ? t("capsule.mobile.sub", {
            state: status.running
              ? t("capsule.mobile.running")
              : t("capsule.mobile.stopped"),
            devices: status.devices?.length ?? 0,
          })
        : t("capsule.mobile.subError");

  const empty = !loading && !error && devices.length === 0 && received.length === 0;

  return (
    <>
      <PanelHead
        title={t("capsule.mobile.title")}
        sub={sub}
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={t("capsule.mobile.refresh")}
            data-tip={t("capsule.mobile.refresh")}
            data-tip-placement="left"
            onClick={() => void load()}
          >
            <RefreshCw size={15} strokeWidth={1.9} aria-hidden="true" />
          </button>
        }
      />

      <div className="cap-list cap-list--rows">
        {error ? (
          <EmptyState
            icon={<Smartphone size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.mobile.loadFailed")}
            tone="error"
            actionLabel={t("capsule.mobile.retry")}
            onAction={() => void load()}
          />
        ) : null}

        {empty ? (
          <EmptyState
            icon={<Smartphone size={22} strokeWidth={1.6} aria-hidden="true" />}
            text={t("capsule.mobile.empty")}
            actionLabel={t("capsule.mobile.openFull")}
            onAction={openFull}
          />
        ) : null}

        {devices.length > 0 ? (
          <>
            <p className="cap-file-section">{t("capsule.mobile.devices")}</p>
            {devices.map((d) => (
              <div key={d.id} className="cap-file-row is-static">
                <span className="cap-file-icon" aria-hidden="true">
                  <Smartphone size={15} strokeWidth={1.8} />
                </span>
                <span className="cap-file-text">
                  <span className="cap-file-name">{d.name}</span>
                  <span className="cap-file-path">
                    {d.last_seen_at
                      ? t("capsule.mobile.deviceSeen", { platform: d.platform })
                      : t("capsule.mobile.deviceOffline", { platform: d.platform })}
                  </span>
                </span>
              </div>
            ))}
          </>
        ) : null}

        {received.length > 0 ? (
          <>
            <p className="cap-file-section">{t("capsule.mobile.recent")}</p>
            {received.map((f) => (
              <div key={f.id} className="cap-file-row is-static">
                <span className="cap-file-icon" aria-hidden="true">
                  <ArrowUpRight size={15} strokeWidth={1.8} />
                </span>
                <span className="cap-file-text">
                  <span className="cap-file-name">{f.name}</span>
                  <span className="cap-file-path">{formatBytes(f.size)}</span>
                </span>
              </div>
            ))}
          </>
        ) : null}
      </div>

      {!empty ? (
        <div className="cap-foot">
          <span className="cap-foot-note">
            <Smartphone size={12} strokeWidth={1.8} aria-hidden="true" />
            {t("capsule.mobile.footNote")}
          </span>
          <button type="button" className="cap-link" onClick={openFull}>
            {t("capsule.mobile.openFull")}
            <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </>
  );
}