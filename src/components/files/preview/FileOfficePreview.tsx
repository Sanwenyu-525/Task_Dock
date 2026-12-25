//! Office 文档原版式只读预览：有界读取 → 本地解析/Canvas，会话归本组件持有。
//! 路径、版本或重试变化时取消旧加载并销毁会话；旧响应不得回填当前文档。

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LockKeyhole } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { fsReadBinary } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { formatSize } from "../../../lib/filesWorkspace/fileMeta";
import {
  mountOfficePreview,
  isLegacyOfficePreviewExt,
  OFFICE_PREVIEW_MAX_BYTES,
  officePreviewFailureKind,
  type OfficePreviewPosition,
  type OfficePreviewSession,
} from "../../../lib/filesWorkspace/officePreview";
import { isRtfPreview, readOfficePreviewText } from "../../../lib/filesWorkspace/officePreviewText";
import { base64ToBytes } from "./mediaToken";
import { extOf } from "./previewKind";
import { PreviewError, PreviewLoading } from "./PreviewState";
import "./officePreview.css";

interface Props {
  path: string;
  name: string;
  size: number | null;
  revisionKey?: string;
}

export default function FileOfficePreview({ path, name, size, revisionKey }: Props) {
  const { t } = useLocale();
  const hostRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<OfficePreviewSession | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState<number | null>(null);
  const [position, setPosition] = useState<OfficePreviewPosition | null>(null);
  const [pageInput, setPageInput] = useState("1");
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof officePreviewFailureKind>>("unknown");
  const [partial, setPartial] = useState(false);
  const [textPreview, setTextPreview] = useState<{ text: string; truncated: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const controller = new AbortController();
    let session: OfficePreviewSession | null = null;
    const destroySession = () => {
      const previous = session;
      session = null;
      if (sessionRef.current === previous) sessionRef.current = null;
      previous?.destroy();
    };
    setStatus("loading");
    setError(null);
    setTooLarge(null);
    setPosition(null);
    setPageInput("1");
    setNavigationError(null);
    setFailure("unknown");
    setPartial(false);
    setTextPreview(null);

    const updatePosition = (next: OfficePreviewPosition) => {
      if (controller.signal.aborted) return;
      setPosition(next);
      setPageInput(String(next.index + 1));
    };

    void (async () => {
      try {
        if (size !== null && size > OFFICE_PREVIEW_MAX_BYTES) {
          setTooLarge(size);
          setStatus("error");
          return;
        }
        const binary = await fsReadBinary(path, OFFICE_PREVIEW_MAX_BYTES);
        if (controller.signal.aborted) return;
        if (binary.truncated || binary.size > OFFICE_PREVIEW_MAX_BYTES) {
          setTooLarge(binary.size);
          setStatus("error");
          return;
        }
        const bytes = base64ToBytes(binary.base64);
        const ext = extOf(name);
        const loadText = async () => {
          const result = await readOfficePreviewText(bytes, ext, controller.signal);
          if (controller.signal.aborted) return;
          setTextPreview(result);
          setStatus("ready");
        };
        if (isRtfPreview(bytes, ext)) {
          await loadText();
          return;
        }
        let failed = false;
        try {
          session = await mountOfficePreview(host, bytes, ext, {
            signal: controller.signal,
            onPositionChange: updatePosition,
            onPartial: () => {
              if (!controller.signal.aborted) setPartial(true);
            },
            onError: (cause) => {
              if (controller.signal.aborted) return;
              failed = true;
              setFailure(officePreviewFailureKind(cause));
              setError(errorMessage(cause));
              setStatus("error");
            },
          });
        } catch (cause) {
          if (controller.signal.aborted) return;
          if (isLegacyOfficePreviewExt(ext) && typeof cause === "object" && cause !== null
            && "code" in cause && cause.code === "unsupported-content") {
            await loadText();
            return;
          }
          throw cause;
        }
        if (controller.signal.aborted) {
          destroySession();
          return;
        }
        if (failed) {
          destroySession();
          return;
        }
        sessionRef.current = session;
        updatePosition(session.getPosition());
        setStatus("ready");
      } catch (cause) {
        if (controller.signal.aborted) return;
        setFailure(officePreviewFailureKind(cause));
        setError(errorMessage(cause));
        setStatus("error");
      }
    })();

    return () => {
      controller.abort();
      destroySession();
    };
    // 文案切换不重读文件；版本键变化必须重建解析会话。
  }, [path, name, size, revisionKey, attempt]);

  const goTo = (index: number) => {
    const session = sessionRef.current;
    if (!session || !position || position.total <= 0 || !Number.isFinite(index)) return;
    const next = Math.min(position.total - 1, Math.max(0, Math.trunc(index)));
    setPageInput(String(next + 1));
    setNavigationError(null);
    void Promise.resolve().then(() => session.goTo(next)).catch((cause) => {
      if (sessionRef.current === session) setNavigationError(errorMessage(cause));
    });
  };

  const commitPageInput = () => {
    const number = Number(pageInput);
    if (!pageInput.trim() || !Number.isInteger(number)) {
      setPageInput(String((position?.index ?? 0) + 1));
      return;
    }
    goTo(number - 1);
  };

  const toolbar = status === "ready" ? (
    <div className="fw-preview-toolbar" aria-label={t("fw.preview.office.navigation")}>
      <span className="fw-preview-office-label" data-tip={t("fw.preview.office.readOnly")}>
        <LockKeyhole size={12} aria-hidden="true" />
        {t("fw.preview.office.readOnly")}
      </span>
      {textPreview ? <span className="fw-preview-office-label">{t("fw.preview.office.textMode")}</span> : null}
      {position && !textPreview ? position.total > 0 ? <div className="fw-preview-toolbar-group">
        <button type="button" className="fw-icon-btn"
          aria-label={t(position.kind === "sheet" ? "fw.preview.office.previousSheet" : "fw.preview.office.previous")}
          disabled={position.index <= 0} onClick={() => goTo(position.index - 1)}>
          <ChevronLeft size={14} aria-hidden="true" />
        </button>
        <input className="input-embedded fw-preview-office-page-input" type="text" inputMode="numeric"
          aria-label={t(position.kind === "sheet" ? "fw.preview.office.sheetInput" : "fw.preview.office.pageInput")}
          value={pageInput} onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setPageInput(event.target.value.replace(/[^\d]/g, "").slice(0, 6))}
          onBlur={commitPageInput} onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            commitPageInput();
          }} />
        <span className="fw-preview-hud-value" aria-live="polite">
          / {position.total}
        </span>
        <button type="button" className="fw-icon-btn"
          aria-label={t(position.kind === "sheet" ? "fw.preview.office.nextSheet" : "fw.preview.office.next")}
          disabled={position.index >= position.total - 1} onClick={() => goTo(position.index + 1)}>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div> : <span className="fw-preview-office-label">{t("fw.preview.office.empty")}</span> : null}
      {position?.kind === "sheet" && !textPreview ? <span className="fw-preview-office-label">{position.label}</span> : null}
    </div>
  ) : null;

  return (
    <div className="fw-preview-office" data-status={status}>
      {toolbar}
      {navigationError ? <p className="fw-preview-encoding" role="alert">{navigationError}</p> : null}
      {status === "ready" && textPreview?.truncated ? (
        <p className="fw-preview-encoding" role="status">{t("fw.preview.office.textTruncated")}</p>
      ) : status === "ready" && partial && !textPreview ? (
        <p className="fw-preview-encoding" role="status">{t("fw.preview.office.partial")}</p>
      ) : status === "ready" && position && !position.layoutComplete && !textPreview ? (
        <p className="fw-preview-encoding" role="status">{t("fw.preview.office.layoutLoading")}</p>
      ) : null}
      <div className="fw-preview-office-content">
        <div ref={hostRef} className="fw-preview-office-host" data-ready={status === "ready" && !textPreview}
          role="region" aria-label={t("fw.preview.office.document", { name })}
          aria-hidden={status !== "ready" || Boolean(textPreview)} data-keyboard-owned="true"
          onKeyDown={(event) => {
            // Canvas/网格先处理方向键，随后阻止文件级全局导航消费同一次按键。
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") event.stopPropagation();
          }} />
        {status === "ready" && textPreview ? (
          <div className="fw-preview-office-text-scroll fw-preview-text-scroll">
            {textPreview.text.trim() ? (
              <article className="fw-md-body fw-preview-office-text">{textPreview.text}</article>
            ) : <p className="fw-preview-empty-text">{t("fw.preview.office.emptyText")}</p>}
          </div>
        ) : status === "loading" ? (
          <div className="fw-preview-office-state"><PreviewLoading label={t("fw.preview.loading")} /></div>
        ) : status === "error" ? (
          <div className="fw-preview-office-state">
            <PreviewError title={tooLarge !== null
              ? t("fw.preview.office.tooLarge", { size: formatSize(tooLarge), limit: formatSize(OFFICE_PREVIEW_MAX_BYTES) })
              : t(failure === "encrypted" ? "fw.preview.office.encrypted"
                : failure === "limit" ? "fw.preview.office.limit"
                : failure === "unsupported" ? "fw.preview.office.unsupported"
                : failure === "timeout" ? "fw.preview.office.timeout"
                : failure === "invalid" ? "fw.preview.office.invalid"
                : failure === "runtime" ? "fw.preview.office.runtime"
                : "fw.preview.office.failed")}
              detail={failure === "runtime" && tooLarge === null ? null : error}
              hint={failure === "runtime" && tooLarge === null
                ? t(import.meta.env.DEV ? "fw.preview.office.runtimeDevHint" : "fw.preview.office.runtimeHint")
                : t("fw.preview.fallbackOpen")}
              onRetry={tooLarge === null ? () => setAttempt((value) => value + 1) : undefined}
              retryLabel={t("common.retry")} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
