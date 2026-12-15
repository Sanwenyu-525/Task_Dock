//! 主窗仅承载胶囊与后台服务；退出停靠后把完整界面交给工作台。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { notifyUiReady, onCapsuleShow, reportCapsuleShowFailure, takeCapsuleShowRequest } from "../lib/bridge";
import { isCapsuleMode, isDockedPhase } from "../lib/edgeSnap";
import { openWorkbenchHome } from "../lib/workbenchNav";
import { useEdgeSnapStore } from "../store/useEdgeSnapStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useUiStore } from "../store/useUiStore";
import { logEvent } from "../lib/diagnostics";
import { errorMessage } from "../lib/errors";

export function useCapsuleHostLifecycle(): void {
  const [readyToShow, setReadyToShow] = useState(0);
  const shown = useRef(0);
  const pendingHide = useRef<Promise<void>>(Promise.resolve());
  const phase = useEdgeSnapStore((state) => state.phase);
  const edge = useEdgeSnapStore((state) => state.dockedEdge);
  const surfaceReady = isCapsuleMode(phase) && edge !== null;
  // 原生几何提交与 React 挂载必须都完成，再撤销启动空白区域并揭示窗口。
  // 不用固定延时猜测 CapsuleDock 首帧是否已出现。
  useLayoutEffect(() => {
    if (!readyToShow || shown.current === readyToShow || !surfaceReady) return;
    let cancelled = false;
    void (async () => {
      await pendingHide.current;
      if (cancelled) return;
      await notifyUiReady();
      if (cancelled) return;
      const win = getCurrentWindow();
      if (!cancelled) {
        await win.show();
        shown.current = readyToShow;
      }
    })().catch(async () => {
      if (cancelled) return;
      await openWorkbenchHome();
      await reportCapsuleShowFailure("显示胶囊失败，请从托盘重试");
    }).catch((error) => {
      logEvent({ level: "WARN", module: "capsule", action: "show", event: "feedback-failed", message: errorMessage(error) });
    });
    return () => { cancelled = true; };
  }, [readyToShow, surfaceReady]);
  useEffect(() => {
    let disposed = false;
    let requested = false;
    let checkPending = true;
    let checking = false;
    let busy = false;
    let listenerReady = false;
    let wasDocked = isDockedPhase(useEdgeSnapStore.getState().phase);
    let unlisten: (() => void) | null = null;
    const failed = async (message: string) => {
      if (disposed) return;
      useUiStore.getState().showToast(message, { kind: "error" });
      await openWorkbenchHome();
      await reportCapsuleShowFailure(message);
    };
    const sync = () => {
      if (disposed || busy || checking) return;
      if (checkPending && listenerReady && useSettingsStore.getState().settings?.snap_enabled && useEdgeSnapStore.getState().redock) {
        void takeRequest();
        return;
      }
      const snap = useEdgeSnapStore.getState();
      const docked = isDockedPhase(snap.phase);
      // 完整面板停靠（`docked-full`）已退役：主窗在停靠期只渲染 `CapsuleDock`，
      // 没有可渲染的完整面板，停留在该相位就是一个空白大窗口。这里主动降级回胶囊
      // 作为兜底（长期偏好侧同样把 `snap_display_mode="full"` 归一到 capsule，
      // 见 `useEdgeSnap` 的 `dockFormFromSetting`），保留分支只为兼容老库/外部请求。
      if (snap.phase === "docked-full") {
        void snap.formSwitch?.("capsule");
        return;
      }
      if (requested) {
        if (!useSettingsStore.getState().settings?.snap_enabled || !snap.redock) return;
        requested = false;
        busy = true;
        void (async () => {
          const ok = snap.phase === "docked-tab"
            ? await snap.restoreTab?.({ reveal: true })
            : docked || await snap.redock!("capsule");
          if (ok && !disposed) {
            setReadyToShow((version) => version + 1);
          } else await failed("显示胶囊失败，请从托盘重试");
        })().catch(async () => {
          await failed("显示胶囊失败，请从托盘重试").catch(() => {});
        }).finally(() => { busy = false; if (!disposed) sync(); });
        return;
      }
      const detached = wasDocked && !docked;
      wasDocked = docked;
      if (detached) {
        // 初始隐藏由原生启动策略负责；普通设置同步不能再排入迟到的 hide，
        // 否则它会覆盖用户刚完成的显示请求。
        pendingHide.current = getCurrentWindow().hide().catch(() => {});
        void openWorkbenchHome();
      }
    };
    const stopSnap = useEdgeSnapStore.subscribe(sync);
    const stopSettings = useSettingsStore.subscribe(sync);
    const takeRequest = async () => {
      if (checking || disposed) return;
      checking = true;
      checkPending = false;
      try {
        if (await takeCapsuleShowRequest() && !disposed) requested = true;
      } catch {
        if (!disposed) useUiStore.getState().showToast("读取胶囊显示请求失败，请从托盘重试", { kind: "error" });
      } finally { checking = false; sync(); }
    };
    void onCapsuleShow(() => {
      checkPending = true;
      // 原生命令已启用吸附，权威设置到达后再领取 pending 请求。
      void useSettingsStore.getState().load().then(sync);
    }).then((stop) => {
      if (disposed) stop();
      else { unlisten = stop; listenerReady = true; sync(); }
    }).catch(() => {
      if (!disposed) useUiStore.getState().showToast("胶囊显示监听失败，请重启应用重试", { kind: "error" });
    });
    sync();
    return () => { disposed = true; stopSnap(); stopSettings(); unlisten?.(); };
  }, []);
}
