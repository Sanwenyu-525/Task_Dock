import { useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import TitleBar from "../components/TitleBar";
import { ConfirmDialog, Dialog } from "../components/ui/Dialog";
import Select from "../components/ui/Select";
import { useLocaleStore } from "../i18n";
import WorkbenchWindowControls from "../workbench/WorkbenchWindowControls";
import WindowResizeGrips from "../components/WindowResizeGrips";
import type { WorkbenchCloseState } from "../workbench/workbenchCloseGuard";
import "../styles.css";
import "../windowControlStyles";
import "../workbench/workbench.css";
import "../styles-components.css";
import "../components/component-library/styles/preview.css";

const calls: string[] = [];
const workbenchWindow = {
  isMaximized: async () => false,
  onResized: async () => () => {},
  minimize: async () => { calls.push("workbench-minimize"); },
  toggleMaximize: async () => { calls.push("workbench-toggle-maximize"); },
  close: async () => { calls.push("workbench-fallback-close"); },
};

Object.assign(window, {
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" } },
    invoke: async (command: string) => { calls.push(command); },
  },
  readWindowChromeCalls: () => calls.slice(),
});
useLocaleStore.getState().syncFromStorage("zh-CN");

function Fixture() {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [standalone, setStandalone] = useState("");
  const [value, setValue] = useState<"sky" | "sea">("sky");
  const [closeState, setCloseState] = useState<WorkbenchCloseState>("idle");
  const workbench = new URLSearchParams(location.search).has("workbench");
  const layers = (
    <>
      <main>
        <button type="button" onClick={() => setOpen(true)}>打开普通弹窗</button>
        {["clip-lightbox", "shelf-lightbox", "cl-full", "ui-dialog-mask gs-mask"].map((selector) => (
          <button key={selector} type="button" onClick={() => setStandalone(selector)}>{selector}</button>
        ))}
      </main>
      <Dialog open={open} title="普通弹窗" onClose={() => setOpen(false)}>
        <input data-autofocus aria-label="内容输入框" />
        <Select ariaLabel="选择颜色" value={value} onChange={setValue}
          options={[{ value: "sky", label: "天空" }, { value: "sea", label: "大海" }]} />
        <button type="button" onClick={() => setConfirm(true)}>打开确认弹窗</button>
        <ConfirmDialog open={confirm} title="确认弹窗" onCancel={() => setConfirm(false)}
          detail={<Select ariaLabel="确认框选项" value={value} onChange={setValue}
            options={[{ value: "sky", label: "天空" }, { value: "sea", label: "大海" }]} />}
          onConfirm={() => setConfirm(false)} />
      </Dialog>
      {standalone ? <StandaloneModal className={standalone} /> : null}
    </>
  );
  return workbench ? (
    <div className="wb-root">
      <div className="wb-main">
        <header className="wb-topbar" data-tauri-drag-region="deep">
          <button type="button" onClick={() => calls.push("ordinary-action")}>普通标题栏操作</button>
          <div className="wb-topbar-actions" />
          <WorkbenchWindowControls window={workbenchWindow} closeState={closeState} onRequestClose={() => {
            calls.push("workbench-close");
            setCloseState("saving");
            requestAnimationFrame(() => setCloseState("failed"));
          }} />
        </header>
        <div style={{ gridArea: "content" }}>{layers}</div>
      </div>
      <WindowResizeGrips />
    </div>
  ) : (
    <div className="dock-window mode-full material-solid">
      <TitleBar />
      <div className="dock-body">{layers}</div>
    </div>
  );
}

function StandaloneModal({ className }: { className: string }) {
  // 覆盖独立全屏模态使用的实际 CSS 和 body Portal 层级。
  return createPortal(
    <div className={className} role="dialog" aria-modal="true" aria-label="独立全屏模态" />,
    document.body,
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
