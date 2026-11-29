//! 从 ClipboardWorkspace 拆出：页头（抽屉头 / WorkbenchPageHeader）、监听状态徽标，
//! 以及状态读取失败、配置异常、旧版本升级暂停、任务关联四条顶部横幅。
//!
//! 纯展示区块：不自行发起 IPC、不持有状态；暂停/恢复、设置、关闭、重试等动作
//! 全部由父组件通过回调注入。DOM 结构、class 名、aria/data-tip 与原实现保持一致。

import {
  AlertTriangle,
  Clipboard,
  Info,
  Link2,
  Loader2,
  Pause,
  Play,
  Settings as SettingsIcon,
  ShieldAlert,
  X,
} from "lucide-react";
import WorkbenchPageHeader from "../../workbench/WorkbenchPageHeader";
import type { ClipboardStatus } from "../../lib/bridge";
import type { LinkTask } from "./types";
import ContextHelpButton from "../help/ContextHelpButton";

export interface ClipboardWorkspaceHeaderProps {
  isDrawer: boolean;
  /** 宽窗口/外壳宿主下可右栏预览，副标题文案随此切换 */
  canPreview: boolean;
  statusTone: string;
  statusLabel: string;
  statusError: string | null;
  configError: ClipboardStatus["configError"];
  /** 未完成隐私授权：暂停按钮替换为「授权采集」入口，不把未授权伪装成暂停。 */
  unauthorized: boolean;
  /** 授权引导文案（已授权为 null）。 */
  consentBanner: string | null;
  legacyPaused: boolean;
  linkTask: LinkTask;
  paused: boolean;
  enabled: boolean;
  pauseBusy: boolean;
  onTogglePause: () => void;
  onOpenConsent: () => void;
  onGoSettings: () => void;
  onClose: () => void;
  onRetryStatus: () => void;
}

export default function ClipboardWorkspaceHeader({
  isDrawer,
  canPreview,
  statusTone,
  statusLabel,
  statusError,
  configError,
  unauthorized,
  consentBanner,
  legacyPaused,
  linkTask,
  paused,
  enabled,
  pauseBusy,
  onTogglePause,
  onOpenConsent,
  onGoSettings,
  onClose,
  onRetryStatus,
}: ClipboardWorkspaceHeaderProps) {
  /** 页头动作在页面态与抽屉态共用；抽屉隐藏帮助入口，关闭按钮只在抽屉出现。 */
  const headActions = (
    <>
      {!isDrawer && <ContextHelpButton articleId="help.clipboard.history" />}
      {unauthorized ? (
        <button
          className="icon-btn sm"
          data-tip="未授权采集：查看采集范围并授权后才会记录新内容"
          aria-label="查看采集范围并授权"
          onClick={onOpenConsent}
        >
          <ShieldAlert size={13} aria-hidden="true" />
        </button>
      ) : (
        <button
          className={`icon-btn sm ${paused ? "active" : ""}`}
          data-tip={
            !enabled
              ? "剪贴板记录已停用，请在设置中开启"
              : paused
                ? "恢复监听"
                : "暂停记录新的剪贴板内容（停止监听与维护线程，仍可查看历史与粘贴）"
          }
          aria-label={paused ? "恢复监听" : "暂停监听"}
          aria-pressed={paused}
          aria-busy={pauseBusy}
          disabled={!enabled || pauseBusy}
          onClick={onTogglePause}
        >
          {pauseBusy ? (
            <Loader2 size={13} className="spin" aria-hidden="true" />
          ) : paused ? (
            <Play size={13} aria-hidden="true" />
          ) : (
            <Pause size={13} aria-hidden="true" />
          )}
        </button>
      )}
      <button className="icon-btn sm" data-tip="剪贴板设置" aria-label="剪贴板设置" onClick={onGoSettings}>
        <SettingsIcon size={13} />
      </button>
      {isDrawer && (
        <button className="icon-btn sm" data-tip="关闭 (Esc)" aria-label="关闭剪贴板" onClick={onClose}>
          <X size={14} />
        </button>
      )}
    </>
  );
  const headStatus = (
    <span className={`clip-status tone-${statusTone}`}>
      <i /> {statusLabel}
    </span>
  );

  return (
    <>
      {isDrawer ? (
        <header className="clip-head">
          <div className="clip-head-title">
            <Clipboard size={15} />
            <span>智能剪贴板</span>
            {headStatus}
          </div>
          <div className="clip-head-actions">{headActions}</div>
        </header>
      ) : (
        <WorkbenchPageHeader
          icon={Clipboard}
          title="智能剪贴板"
          meta={headStatus}
          subtitle={
            canPreview
              ? "搜索与筛选历史；点卡片在右侧预览，勾选可批量复制"
              : "搜索与筛选历史；点卡片打开完整详情，勾选可批量复制"
          }
          actions={<div className="clip-head-actions">{headActions}</div>}
        />
      )}
      {statusError && (
        <div className="empty-hint error-text" role="status">
          剪贴板状态读取失败：{statusError}（下方状态可能不是最新）
          <button className="btn sm" onClick={onRetryStatus}>
            重试
          </button>
        </div>
      )}

      {configError && (
        <div className="clip-link-banner clip-config-banner" role="alert">
          <AlertTriangle size={12} />
          <span>
            {configError.message}
            {configError.keys.length > 0 ? `（键：${configError.keys.join("、")}）` : ""}
            。监听线程仍在运行，但不会记录任何新内容；损坏的原始值已保留，可在设置中修复。
          </span>
          <button className="link-btn" onClick={onGoSettings}>去修复</button>
        </div>
      )}

      {consentBanner && (
        <div className="clip-link-banner clip-consent-banner" role="status">
          <ShieldAlert size={12} aria-hidden="true" />
          <span>{consentBanner}</span>
          <button className="link-btn" onClick={onOpenConsent}>
            {unauthorized ? "查看采集范围并授权" : "查看授权"}
          </button>
        </div>
      )}

      {!consentBanner && legacyPaused && (
        <div className="clip-link-banner" role="status">
          <Info size={12} />
          <span>从旧版本升级：为避免未经确认的记录，剪贴板自动采集默认保持暂停，Task Dock 不会自行开始记录。</span>
          <button className="link-btn" onClick={onGoSettings}>去设置</button>
        </div>
      )}

      {linkTask && (
        <div className="clip-link-banner">
          <Link2 size={12} />
          <span>为任务「{linkTask.title}」选择要关联的条目或分组；关联后抽屉会自动关闭。</span>
          <button className="link-btn" onClick={onClose}>取消</button>
        </div>
      )}
    </>
  );
}
