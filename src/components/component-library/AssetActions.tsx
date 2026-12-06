import { useEffect, useRef, useState } from "react";
import { Copy, FileText } from "lucide-react";
import { t } from "../../i18n";
import { copyText } from "../../lib/clipboard";
import { Dialog } from "../ui/Dialog";
import { useRovingRadioGroup } from "../ui/radioGroup";
import type { CatalogAsset } from "./catalogModel";
import type { PreviewSession } from "./preview/usePreviewSession";
import { assetPrompt } from "./assetPrompt";

type CopyAction = (value: string, successMessage: string) => void;

type PromptMode = "reuse" | "portable";
interface PromptPreview {
  texts: Record<PromptMode, string>;
  mode: PromptMode;
  status: "ready" | "copying" | "copied" | "failed";
}

export function AssetActions({ asset, session }: { asset: CatalogAsset; session?: PreviewSession }) {
  const [preview, setPreview] = useState<PromptPreview | null>(null);
  const group = useRovingRadioGroup();
  const open = (trigger: HTMLButtonElement) => {
    const root = trigger.closest(".cl-focus-workbench");
    setPreview({
      texts: { reuse: assetPrompt(asset, "reuse", root, session), portable: assetPrompt(asset, "portable", root, session) },
      mode: "portable",
      status: "ready",
    });
  };
  const copy = async () => {
    if (!preview || preview.status === "copying") return;
    const pending = { ...preview, status: "copying" as const };
    setPreview(pending);
    const ok = await copyText(pending.texts[pending.mode]);
    setPreview(current => current === pending ? { ...pending, status: ok ? "copied" : "failed" } : current);
  };
  return (
    <span className="cl-ai-action">
      <button type="button" className="btn sm" aria-haspopup="dialog" onClick={event => open(event.currentTarget)}>
        <FileText size={14} aria-hidden="true" /> {t("cl.ai.label")}
      </button>
      {preview && <Dialog open onClose={() => setPreview(null)} size="lg" panelClassName="cl-prompt-dialog"
        title={t("cl.ai.title", { name: asset.name })} footer={<>
          {preview.status === "copied" && <span role="status">{t("cl.ai.copied")}</span>}
          {preview.status === "failed" && <span role="alert">{t("cl.detail.copyFailed")}</span>}
          <button type="button" className="btn primary" disabled={preview.status === "copying"} onClick={() => void copy()}>
            <Copy size={15} aria-hidden="true" /> {t("cl.ai.copyFull")}
          </button>
        </>}>
        <div {...group} className="cl-prompt-modes" role="radiogroup" aria-label={t("cl.ai.purpose")}>
          {(["portable", "reuse"] as const).map(mode => (
            <button key={mode} type="button" role="radio" aria-checked={preview.mode === mode} tabIndex={preview.mode === mode ? 0 : -1}
              className="cl-view-btn" onClick={() => { if (preview.mode !== mode) setPreview({ ...preview, mode, status: "ready" }); }}>
              {t(mode === "reuse" ? "cl.ai.reuse" : "cl.ai.portable")}
            </button>
          ))}
        </div>
        <pre key={preview.mode} className="cl-prompt-text" tabIndex={0} aria-label={t("cl.ai.body")}>{preview.texts[preview.mode]}</pre>
      </Dialog>}
    </span>
  );
}

export function TokenDetails({ asset, onCopy }: { asset: CatalogAsset; onCopy: CopyAction }) {
  const token = asset.token!;
  const root = useRef<HTMLDivElement>(null);
  const [effective, setEffective] = useState("");
  useEffect(() => {
    if (asset.sourceId !== "builtin" || asset.reach !== "global") return;
    const read = () => setEffective(root.current ? getComputedStyle(root.current).getPropertyValue(token.name).trim() : "");
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme", "data-preset", "data-material"] });
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    media?.addEventListener("change", read);
    return () => { observer.disconnect(); media?.removeEventListener("change", read); };
  }, [asset.sourceId, asset.reach, token.name]);
  return (
    <div ref={root} className="cl-token-detail">
      {token.category === "color" && <span className="cl-token-sample" style={{ backgroundColor: effective || (/^(#|rgb|hsl)/i.test(token.value) ? token.value : undefined) }} />}
      <dl><dt>{t("cl.token.definition")}</dt><dd><code>{token.value}</code></dd>
        <dt>{t("cl.token.effective")}</dt><dd><code>{effective || t("cl.token.hostValue")}</code></dd>
        <dt>{t("cl.detail.source")}</dt><dd><code>{asset.modulePath}{asset.line ? ":" + asset.line : ""}</code></dd></dl>
      <button type="button" className="btn sm" onClick={() => onCopy(token.name, t("cl.copied"))}><Copy size={14} aria-hidden="true" />{t("cl.token.copyName")}</button>
      {!!token.themeValues?.length && <details><summary>{t("cl.token.overrides")}</summary>
        <dl>{token.themeValues.map(v => <div key={v.source + ":" + v.line}><dt><code>{v.selector}</code></dt><dd>{v.value}</dd></div>)}</dl>
      </details>}
    </div>
  );
}
