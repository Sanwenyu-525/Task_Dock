//! 工作空间内部「模块级」未保存离开保护。
//!
//! 与 `tabGuard` 的分工：
//! - `tabGuard` 拦截全局 Tab 切换（跨页面）；
//! - 本模块拦截**同一工作空间内的模块切换与项目切换**。非正文模块多为显式保存表单，
//!   切走会直接卸载并丢草稿，因此面板只注册「是否脏 / 放弃时如何收尾」，由
//!   `ProjectWorkspacePanel.switchModule` 与项目离开守卫统一询问，不各自复制拦截逻辑。
//!
//! 注册顺序即优先级：后注册（最后挂载）的守卫生效；面板卸载即注销，不留全局状态。

import { useEffect, useRef } from "react";

export interface ModuleGuardEntry {
  id: string;
  /** 用于确认文案的表单/模块名称（允许随渲染变化）。 */
  label: () => string;
  isDirty: () => boolean;
  /** 用户明确放弃修改时执行：清空草稿 / 关闭编辑器。 */
  discard: () => void;
}

const guards = new Map<string, ModuleGuardEntry>();

export function registerModuleGuard(entry: ModuleGuardEntry): () => void {
  guards.set(entry.id, entry);
  return () => {
    if (guards.get(entry.id) === entry) guards.delete(entry.id);
  };
}

/** 当前生效（最后注册）的模块守卫。 */
export function activeModuleGuard(): ModuleGuardEntry | null {
  let last: ModuleGuardEntry | null = null;
  for (const entry of guards.values()) last = entry;
  return last;
}

/** 仅当活动守卫确实有未保存内容时返回它；否则返回 null（可直接放行）。 */
export function dirtyModuleGuard(): ModuleGuardEntry | null {
  const guard = activeModuleGuard();
  return guard && guard.isDirty() ? guard : null;
}

/**
 * 面板接入 helper（与 `useTabGuard` 同风格）。
 *
 * `useEffect` 只在 id 变化时注册一次，脏状态经 ref 读取最新值，输入过程不会反复
 * 重建注册表；卸载自动注销。
 */
export function useModuleGuard(opts: {
  id: string;
  label: string;
  dirty: boolean;
  discard: () => void;
}) {
  const latest = useRef(opts);
  latest.current = opts;
  useEffect(() => {
    return registerModuleGuard({
      id: opts.id,
      label: () => latest.current.label,
      isDirty: () => latest.current.dirty,
      discard: () => latest.current.discard(),
    });
  }, [opts.id]);
}
