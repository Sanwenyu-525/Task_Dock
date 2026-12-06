//! 添加 / 编辑网址弹层：URL、名称、打开方式。
//!
//! 边界：
//! - URL 是身份字段，编辑时只读（换网址 = 新增后删除旧项）；
//! - 保存失败保留输入并就近提示；保存中禁止重复提交；
//! - 打开方式只允许「跟随默认」或真实扫描到的浏览器（category=browser）。

import { useMemo, useState } from "react";
import { Globe2 } from "lucide-react";
import { Dialog, Select } from "../../ui";
import { useLocale } from "../../../hooks/useLocale";
import type { MessageKey } from "../../../i18n";
import { errorMessage } from "../../../lib/errors";
import { navSaveTarget, navUpdateTarget, type NavTarget } from "../../../lib/navigation";
import type { BrowserItem, UrlInputError } from "./browserModel";
import { defaultWebsiteName, parseWebsiteUrl } from "./browserModel";

interface Props {
  mode: "add" | "edit";
  /** 编辑时的目标；新增为 null。 */
  target: BrowserItem | null;
  /** 浏览器候选（application + category=browser）。 */
  browsers: readonly NavTarget[];
  onClose: () => void;
  /** 保存成功后由调用方刷新列表并关闭弹层。 */
  onSaved: () => void | Promise<void>;
}

const URL_ERROR_KEY: Record<UrlInputError, MessageKey> = {
  empty: "browser.error.urlEmpty",
  scheme: "browser.error.urlScheme",
  credentials: "browser.error.urlCredentials",
  host: "browser.error.urlHost",
};

export default function WebsiteEditorDialog({
  mode,
  target,
  browsers,
  onClose,
  onSaved,
}: Props) {
  const { t } = useLocale();
  const [url, setUrl] = useState(target?.url ?? "");
  const [name, setName] = useState(target?.name ?? "");
  const [nameTouched, setNameTouched] = useState(mode === "edit");
  const [browserId, setBrowserId] = useState(target?.browserTargetId ?? "");
  const [busy, setBusy] = useState(false);
  const [urlError, setUrlError] = useState<UrlInputError | null>(null);
  const [nameError, setNameError] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const browserOptions = useMemo(
    () => [
      { value: "", label: t("browser.dialog.followDefault") },
      ...browsers.map((browser) => ({
        value: browser.id,
        label: browser.display_name,
      })),
    ],
    [browsers, t],
  );

  const onUrlChange = (next: string) => {
    setUrl(next);
    setUrlError(null);
    if (!nameTouched) setName(defaultWebsiteName(next));
  };

  const save = async () => {
    if (busy) return;
    setError(null);
    const parsed = parseWebsiteUrl(url);
    if (!parsed.ok) {
      setUrlError(parsed.reason);
      return;
    }
    const finalName = (nameTouched ? name : defaultWebsiteName(parsed.url)).trim();
    if (!finalName) {
      setNameError(true);
      return;
    }
    setBusy(true);
    try {
      if (mode === "add") {
        await navSaveTarget({
          target_type: "url",
          display_name: finalName,
          url: parsed.url,
          // 用户主动添加同名网址 = 采纳新名称，不静默沿用旧名。
          overwrite_name: true,
          ...(browserId ? { browser_target_id: browserId } : {}),
        });
      } else if (target) {
        await navUpdateTarget(target.id, {
          display_name: finalName,
          // 空字符串 = 清除覆盖，回退全局默认。
          browser_target_id: browserId,
        });
      }
      await onSaved();
    } catch (cause) {
      setError(t("browser.error.saveFailed", { error: errorMessage(cause) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={mode === "add" ? t("browser.dialog.addTitle") : t("browser.dialog.editTitle")}
      size="md"
      ariaLabel={mode === "add" ? t("browser.dialog.addTitle") : t("browser.dialog.editTitle")}
      footer={
        <>
          <span className="browser-dialog-hint">{t("browser.dialog.urlHint")}</span>
          <div className="browser-dialog-actions">
            <button type="button" className="btn primary" onClick={() => void save()} disabled={busy}>
              {busy ? t("browser.dialog.saving") : t("browser.dialog.save")}
            </button>
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              {t("browser.dialog.cancel")}
            </button>
          </div>
        </>
      }
    >
      <div className="browser-editor">
        <label className="browser-field">
          <span className="browser-field-label">{t("browser.dialog.url")}</span>
          <input
            className={`input${urlError ? " is-invalid" : ""}`}
            value={url}
            readOnly={mode === "edit"}
            placeholder="https://example.com"
            aria-invalid={Boolean(urlError)}
            aria-label={t("browser.dialog.url")}
            onChange={(event) => onUrlChange(event.target.value)}
            onBlur={() => {
              const parsed = parseWebsiteUrl(url);
              if (!parsed.ok) setUrlError(parsed.reason);
            }}
          />
          {urlError ? (
            <span className="browser-field-error" role="alert">
              {t(URL_ERROR_KEY[urlError])}
            </span>
          ) : mode === "edit" ? (
            <span className="browser-field-note">{t("browser.dialog.urlReadOnly")}</span>
          ) : null}
        </label>

        <label className="browser-field">
          <span className="browser-field-label">{t("browser.dialog.name")}</span>
          <input
            className={`input${nameError ? " is-invalid" : ""}`}
            value={name}
            maxLength={120}
            placeholder={t("browser.dialog.namePlaceholder")}
            aria-invalid={nameError}
            aria-label={t("browser.dialog.name")}
            onChange={(event) => {
              setNameTouched(true);
              setName(event.target.value);
              setNameError(false);
            }}
          />
          {nameError ? (
            <span className="browser-field-error" role="alert">
              {t("browser.error.nameRequired")}
            </span>
          ) : null}
        </label>

        <div className="browser-field">
          <span className="browser-field-label">{t("browser.dialog.openWith")}</span>
          <Select
            value={browserId}
            options={browserOptions}
            onChange={setBrowserId}
            ariaLabel={t("browser.dialog.openWith")}
            block
          />
          {browsers.length === 0 ? (
            <span className="browser-field-note">
              <Globe2 size={12} aria-hidden="true" /> {t("browser.dialog.noBrowser")}
            </span>
          ) : null}
        </div>

        {error ? (
          <div className="browser-field-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
