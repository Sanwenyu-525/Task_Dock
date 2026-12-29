//! 工作台关闭探测回执（与 Rust `project_workspace_window/events.rs` 的
//! `EVENT_WORKBENCH_CLOSE_PROBE` / `workbench_close_probe_ack` 配对）。
//!
//! 为什么需要它（2026-12-26，dev server 退出后窗口无法关闭）：
//! 工作台注册 `onCloseRequested` 后，Tauri 2 的 Rust 侧看到 JS 监听就对每次
//! CloseRequested 无条件 `prevent_close`，把放行交给前端 JS 调 `destroy()`；而监听
//! 注册只在窗口销毁时才清理。dev server 退出后页面刷新到错误页（或 WebView 崩溃/
//! 卡死）时页面里已没有 JS 能放行，窗口永远关不掉，只能结束进程。
//! Rust 因此在 CloseRequested 后发一个带序号的 `workbench-close-probe`：本模块收到
//! 就回执，证明前端还活着（关闭继续由关闭协调器负责）；超时没有回执，Rust 直接
//! 销毁窗口兜底。
//!
//! 约束：只回执序号，不承载业务数据；走原始 `invoke`（窗口销毁期间 IPC 失败是预期，
//! 不写诊断、不弹错误）。

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export const WORKBENCH_CLOSE_PROBE_EVENT = "workbench-close-probe";

export interface WorkbenchCloseProbePayload {
  seq: number;
}

/** 安装关闭探测应答；返回停止函数。安装失败由调用方忽略（不阻塞关闭协调器）。 */
export async function installWorkbenchCloseProbe(): Promise<UnlistenFn> {
  return listen<WorkbenchCloseProbePayload>(WORKBENCH_CLOSE_PROBE_EVENT, (event) => {
    const seq = event.payload?.seq;
    if (typeof seq !== "number" || !Number.isFinite(seq)) return;
    void invoke("workbench_close_probe_ack", { seq }).catch(() => {});
  });
}