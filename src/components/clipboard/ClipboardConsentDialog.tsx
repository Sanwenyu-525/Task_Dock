//! 首次/升级采集授权对话框。
//!
//! 只负责「让用户看清范围并做出决定」，不做任何本地推断：
//! - 决定写入后端的版本化授权记录（`clipboard_consent_decide`），前端开关不是安全边界；
//! - 文本是基础范围且不可取消；图片/文件路径/网页富文本可分别勾选，图片必须单独授权；
//! - 「暂不开启」保持待确认状态，下次进入仍会引导，不伪造为已同意；
//! - 升级用户预填原有偏好，并在说明里写清「确认后按原偏好恢复」；
//! - 未授权期间历史查看与手动粘贴不受影响，文案必须如实说明，避免用户以为数据被删。

import { useEffect, useState } from "react";
import { Image, Info, Link2, ShieldCheck } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { Switch } from "../ui";
import { errorMessage } from "../../lib/errors";
import {
  clipboardConsentDecide,
  type ClipboardConsentScopes,
  type ClipboardConsentSnapshot,
  type ClipboardStatus,
} from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";

interface ClipboardConsentDialogProps {
  open: boolean;
  consent: ClipboardConsentSnapshot | null;
  onClose: () => void;
  /** 决定成功后回传后端最新状态；调用方据此刷新页头与设置。 */
  onDecided?: (status: ClipboardStatus) => void;
  onError?: (message: string) => void;
}

export function prefillScopes(consent: ClipboardConsentSnapshot | null): ClipboardConsentScopes {
  // 升级确认：预填升级前的真实偏好，让「确认后按原偏好恢复」可核对；
  // 全新安装：最小范围（只文本），图片/文件/HTML 由用户主动勾选。
  const source = consent?.state === "pending_upgrade" ? consent.prior?.scopes : consent?.scopes;
  return {
    text: true,
    images: Boolean(source?.images),
    html: Boolean(source?.html),
    files: Boolean(source?.files),
  };
}

export function ClipboardConsentDialog({
  open,
  consent,
  onClose,
  onDecided,
  onError,
}: ClipboardConsentDialogProps) {
  const { t } = useLocale();
  const [scopes, setScopes] = useState<ClipboardConsentScopes>(() => prefillScopes(consent));
  const [busy, setBusy] = useState<"grant" | "defer" | "decline" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 每次打开都回到「按当前后端状态预填」，避免沿用上一次未提交的勾选。
  useEffect(() => {
    if (!open) return;
    setScopes(prefillScopes(consent));
    setError(null);
    setBusy(null);
  }, [open, consent]);

  const upgrade = consent?.state === "pending_upgrade";
  const prior = consent?.prior;
  const priorText = prior
    ? [
        prior.enabled
          ? t("settings.clipboard.consentPriorEnabled")
          : t("settings.clipboard.consentPriorDisabled"),
        prior.paused ? t("settings.clipboard.consentPriorPaused") : t("settings.clipboard.consentPriorRunning"),
      ].join("，")
    : "";

  async function decide(action: "grant" | "defer" | "decline") {
    setBusy(action);
    setError(null);
    try {
      const status = await clipboardConsentDecide(
        action,
        action === "grant" ? { ...scopes, text: true } : undefined,
      );
      onDecided?.(status);
      onClose();
    } catch (e) {
      const message = errorMessage(e);
      setError(t("settings.clipboard.consentFailed", { error: message }));
      onError?.(message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      size="md"
      ariaLabel={t("settings.clipboard.consentTitle")}
      title={
        <span className="ui-confirm-title">
          <ShieldCheck size={14} aria-hidden="true" />
          {t("settings.clipboard.consentTitle")}
        </span>
      }
      footer={
        <>
          <button type="button" className="btn sm" disabled={!!busy} onClick={() => void decide("decline")}>
            {t("settings.clipboard.consentDecline")}
          </button>
          <button type="button" className="btn sm" disabled={!!busy} onClick={() => void decide("defer")}>
            {t("settings.clipboard.consentDefer")}
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={!!busy}
            onClick={() => void decide("grant")}
          >
            {t("settings.clipboard.consentGrant")}
          </button>
        </>
      }
    >
      <p className="setting-note">{t("settings.clipboard.consentNote")}</p>
      {upgrade && (
        <div className="setting-note" role="status">
          <Info size={12} aria-hidden="true" />{" "}
          <strong>{t("settings.clipboard.consentUpgradeNote", { prior: priorText })}</strong>
        </div>
      )}

      <div className="clip-consent-scopes">
        <div className="clip-consent-scope is-locked">
          <span>
            <Link2 size={12} aria-hidden="true" /> {t("settings.clipboard.consentScopeText")}
          </span>
          <Switch checked disabled ariaLabel={t("settings.clipboard.consentScopeText")} onChange={() => {}} />
        </div>
        <div className="clip-consent-scope">
          <span>
            <Image size={12} aria-hidden="true" /> {t("settings.clipboard.consentScopeImages")}
          </span>
          <Switch
            checked={scopes.images}
            ariaLabel={t("settings.clipboard.consentScopeImages")}
            onChange={(v) => setScopes((s) => ({ ...s, images: v }))}
          />
        </div>
        <div className="clip-consent-scope">
          <span>{t("settings.clipboard.consentScopeHtml")}</span>
          <Switch
            checked={scopes.html}
            ariaLabel={t("settings.clipboard.consentScopeHtml")}
            onChange={(v) => setScopes((s) => ({ ...s, html: v }))}
          />
        </div>
        <div className="clip-consent-scope">
          <span>{t("settings.clipboard.consentScopeFiles")}</span>
          <Switch
            checked={scopes.files}
            ariaLabel={t("settings.clipboard.consentScopeFiles")}
            onChange={(v) => setScopes((s) => ({ ...s, files: v }))}
          />
        </div>
      </div>

      <p className="setting-note">{t("settings.clipboard.consentImagesHint")}</p>
      {error && (
        <p className="setting-note error-text" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
