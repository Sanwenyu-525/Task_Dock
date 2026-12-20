//! 桌面层重命名临时窗口：普通可聚焦小窗（桌面层本身不放文本输入）。
//! 回车提交、Esc / 失焦取消；失败时保留窗口与已输入文本并显示原因。

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useLocale } from "../hooks/useLocale";
import {
  desktopLayerPromptCancel,
  desktopLayerPromptState,
  desktopLayerPromptSubmit,
  type DesktopPromptInitial,
} from "../lib/bridge/desktopLayer";
import { errorMessage } from "../lib/errors";

export default function PromptApp() {
  const { t } = useLocale();
  const [initial, setInitial] = useState<DesktopPromptInitial | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const initialised = useRef(false);

  useEffect(() => {
    let alive = true;
    void desktopLayerPromptState().then(
      (state) => {
        if (!alive || !state) return;
        setInitial(state);
        setValue(state.name);
      },
      (cause) => {
        if (alive) setError(errorMessage(cause));
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!initial || initialised.current) return;
    const input = inputRef.current;
    if (!input) return;
    initialised.current = true;
    input.focus();
    const name = initial.name;
    if (!initial.is_dir) {
      const dot = name.lastIndexOf(".");
      const end = dot > 0 ? dot : name.length;
      input.setSelectionRange(0, end);
    } else {
      input.select();
    }
  }, [initial]);

  async function submit() {
    if (!initial || busy) return;
    if (!value.trim()) {
      setError(t("desktopLayer.prompt.empty"));
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await desktopLayerPromptSubmit(initial.request_id, value);
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submit();
  }

  function cancel() {
    if (!initial || busy) return;
    void desktopLayerPromptCancel(initial.request_id).catch(() => {});
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <div className="dlp-root" data-testid="desktop-layer-prompt">
      <form className="dlp-card" onSubmit={onSubmit}>
        <div className="dlp-head">
          <span className="dlp-title">{t("desktopLayer.prompt.title")}</span>
          <span className="dlp-hint">{t("desktopLayer.prompt.hint")}</span>
        </div>
        <input
          ref={inputRef}
          className="dlp-input"
          data-testid="desktop-layer-prompt-input"
          value={value}
          disabled={!initial || busy}
          spellCheck={false}
          autoComplete="off"
          aria-label={t("desktopLayer.prompt.title")}
          onChange={(event) => {
            setValue(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onKeyDown}
        />
        {error ? (
          <div className="dlp-error" role="alert" data-testid="desktop-layer-prompt-error">
            {error}
          </div>
        ) : null}
        <div className="dlp-actions">
          <button
            type="button"
            className="dlp-btn"
            data-testid="desktop-layer-prompt-cancel"
            onClick={cancel}
            disabled={!initial || busy}
          >
            {t("desktopLayer.prompt.cancel")}
          </button>
          <button
            type="submit"
            className="dlp-btn is-primary"
            data-testid="desktop-layer-prompt-submit"
            disabled={!initial || busy}
          >
            {t("desktopLayer.prompt.confirm")}
          </button>
        </div>
      </form>
    </div>
  );
}