import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Copy, FileText, X } from "lucide-react";
import { t } from "../../i18n";
import { copyText } from "../../lib/clipboard";
import { useRovingRadioGroup } from "../ui/radioGroup";
import type { CatalogAsset } from "./catalogModel";
import type { PreviewSession } from "./preview/usePreviewSession";
import { assetPrompt } from "./assetPrompt";

type CopyAction = (value: string, successMessage: string) => void;

type PromptMode = "reuse" | "portable";
const QUALITY_VALUES = [1, 2, 3] as const;
type PromptQuality = typeof QUALITY_VALUES[number];
const QUALITY_LABELS = { 1: "cl.ai.quality.brief", 2: "cl.ai.quality.standard", 3: "cl.ai.quality.detailed" } as const;
const QUALITY_HINTS = { 1: "cl.ai.quality.briefHint", 2: "cl.ai.quality.standardHint", 3: "cl.ai.quality.detailedHint" } as const;

interface PromptSnapshot {
  assetKey: string;
  heading: string;
  backLabel: string;
  texts: Record<PromptMode, Record<PromptQuality, string>>;
}

interface PromptSelection {
  mode: PromptMode;
  quality: PromptQuality;
  status: "ready" | "copied" | "failed";
}

type OpenPrompt = (snapshot: PromptSnapshot, trigger: HTMLButtonElement) => void;
const PromptContext = createContext<OpenPrompt | null>(null);

/** 仅切换检查器内部视图；原资产、详情和预览会话保持挂载。 */
export function useInspectorPrompt(assetKey: string | null) {
  const [snapshot, setSnapshot] = useState<PromptSnapshot | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const restore = useRef(false);
  const active = snapshot?.assetKey === assetKey ? snapshot : null;
  useLayoutEffect(() => {
    if (snapshot && !active) {
      trigger.current = null;
      setSnapshot(null);
    }
    if (!active && restore.current) {
      restore.current = false;
      if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
      trigger.current = null;
    }
  }, [snapshot, active]);
  const open: OpenPrompt = (next, button) => {
    trigger.current = button;
    setSnapshot(next);
  };
  const back = () => {
    restore.current = true;
    setSnapshot(null);
  };
  return { active, open, back };
}

export function AssetActions({ asset, session }: { asset: CatalogAsset; session?: PreviewSession }) {
  const show = useContext(PromptContext);
  if (!show) return null;
  const open = (trigger: HTMLButtonElement) => {
    if (trigger.closest("[inert]")) return;
    const root = trigger.closest(".cl-focus-workbench");
    // 隐藏详情前采集真实预览。切换模式、等级不重测不可见的组件。
    const generate = (mode: PromptMode): Record<PromptQuality, string> => ({
      1: assetPrompt(asset, mode, root, session, { quality: 1 }),
      2: assetPrompt(asset, mode, root, session, { quality: 2 }),
      3: assetPrompt(asset, mode, root, session, { quality: 3 }),
    });
    show({
      assetKey: asset.key,
      heading: t("cl.ai.title", { name: asset.name }),
      backLabel: t(asset.assetType === "react-component" ? "cl.ai.back" : "cl.ai.backAsset", { name: asset.name }),
      texts: { reuse: generate("reuse"), portable: generate("portable") },
    }, trigger);
  };
  return (
    <span className="cl-ai-action">
      <button type="button" className="btn sm" onClick={event => open(event.currentTarget)}>
        <FileText size={14} aria-hidden="true" /> {t("cl.ai.label")}
      </button>
    </span>
  );
}

export function InspectorViews({ prompt, onClose, children }: {
  prompt: ReturnType<typeof useInspectorPrompt>;
  onClose: () => void;
  children: ReactNode;
}) {
  // 写入锁由检查器持有；返回、切换资产或重新打开均不允许并行写入。
  const [copying, setCopying] = useState(false);
  const copyInFlight = useRef(false);
  const write = async (text: string) => {
    if (copyInFlight.current) return;
    copyInFlight.current = true;
    setCopying(true);
    try {
      return await copyText(text);
    } catch {
      return false;
    } finally {
      copyInFlight.current = false;
      setCopying(false);
    }
  };
  return (
    <div className="cl-inspector-views" data-view={prompt.active ? "ai-prompt" : "detail"}>
      <div className="cl-inspector-detail" inert={!!prompt.active} aria-hidden={prompt.active ? true : undefined}>
        <PromptContext.Provider value={prompt.open}>{children}</PromptContext.Provider>
      </div>
      {prompt.active && <PromptView snapshot={prompt.active} onBack={prompt.back} onClose={onClose}
        copying={copying} write={write} />}
    </div>
  );
}

function PromptView({ snapshot, onBack, onClose, copying, write }: {
  snapshot: PromptSnapshot;
  onBack: () => void;
  onClose: () => void;
  copying: boolean;
  write: (text: string) => Promise<boolean | undefined>;
}) {
  const [preview, setPreview] = useState<PromptSelection>({ mode: "portable", quality: 2, status: "ready" });
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
  const modeGroup = useRovingRadioGroup();
  const qualityGroup = useRovingRadioGroup();
  const text = snapshot.texts[preview.mode][preview.quality];
  const copy = async () => {
    const ok = await write(text);
    // 忽略被锁拦截的副本、已关闭的视图和已切换选项的回执。
    if (ok === undefined) return;
    setPreview(current => current === preview ? { ...current, status: ok ? "copied" : "failed" } : current);
  };
  return (
    <section className="cl-prompt-view" aria-label={snapshot.heading}>
      <header className="cl-prompt-head">
        <button ref={back} type="button" className="btn ghost sm" data-prompt-back title={snapshot.backLabel} onClick={onBack}>
          <ChevronLeft size={15} aria-hidden="true" /><span>{snapshot.backLabel}</span>
        </button>
        <strong title={snapshot.heading}>{snapshot.heading}</strong>
        <button type="button" className="icon-btn sm" aria-label={t("dialog.close")} onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <div className="cl-prompt-options">
        <div {...modeGroup} className="cl-prompt-modes" role="radiogroup" aria-label={t("cl.ai.purpose")}>
          {(["portable", "reuse"] as const).map(mode => (
            <button key={mode} type="button" role="radio" aria-checked={preview.mode === mode} tabIndex={preview.mode === mode ? 0 : -1}
              className="cl-view-btn" onClick={() => { if (preview.mode !== mode) setPreview({ ...preview, mode, status: "ready" }); }}>
              {t(mode === "reuse" ? "cl.ai.reuse" : "cl.ai.portable")}
            </button>
          ))}
        </div>
        <div {...qualityGroup} className="cl-prompt-modes" role="radiogroup" aria-label={t("cl.ai.quality")}>
          {QUALITY_VALUES.map(quality => (
            <button key={quality} type="button" role="radio" aria-checked={preview.quality === quality}
              tabIndex={preview.quality === quality ? 0 : -1} className="cl-view-btn"
              onClick={() => { if (preview.quality !== quality) setPreview({ ...preview, quality, status: "ready" }); }}>
              {t(QUALITY_LABELS[quality])}
            </button>
          ))}
        </div>
        <p className="cl-prompt-quality-hint" aria-live="polite">{t(QUALITY_HINTS[preview.quality])}</p>
      </div>
      <pre key={`${preview.mode}/${preview.quality}`} className="cl-prompt-text" tabIndex={0} aria-label={t("cl.ai.body")}>{text}</pre>
      <footer className="cl-prompt-copy">
        {!copying && preview.status === "copied" && <span role="status">{t("cl.ai.copied")}</span>}
        {!copying && preview.status === "failed" && <span role="alert">{t("cl.detail.copyFailed")}</span>}
        <button type="button" className="btn primary" disabled={copying} onClick={() => void copy()}>
          <Copy size={15} aria-hidden="true" /> {t("cl.ai.copyFull")}
        </button>
      </footer>
    </section>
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
