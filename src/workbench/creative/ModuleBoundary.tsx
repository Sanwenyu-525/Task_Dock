//! 专业模块渲染边界（2026-11-29）。
//!
//! 背景：`RevisionPanel` 在修订列表缺少 `chapter` 字段时抛 TypeError，
//! 异常一路上浮到工作空间外壳的 ErrorBoundary，整页变成
//! 「「工作空间」暂时无法显示」——侧栏、页头、其它模块一起失效。
//! 一个模块的数据契约被破坏，不应该等于整个工作空间不可用。
//!
//! 约束：
//! - 只兜「渲染期异常」，不吞 IPC 失败：异步失败仍由模块自己的错误态处理；
//! - 错误态给出真实原因（截断）与「重试」；不把异常伪装成空数据；
//! - 不包外壳骨架，只包模块子树，侧栏与页头保持可用。

import type { ErrorInfo, ReactNode } from "react";
import { Component } from "react";
import { WorkspaceState } from "../../components/ui";

interface ModuleBoundaryProps {
  moduleId: string;
  children: ReactNode;
}

interface ModuleBoundaryState {
  error: Error | null;
}

export default class ModuleBoundary extends Component<ModuleBoundaryProps, ModuleBoundaryState> {
  state: ModuleBoundaryState = { error: null };

  // 必须用 getDerivedStateFromError 进入错误态；componentDidCatch 只负责留痕。
  static getDerivedStateFromError(error: Error): ModuleBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 保留可诊断信息，但不把堆栈渲染给用户；控制台用于开发者定位。
    console.error(`[creative-module:${this.props.moduleId}] 渲染失败`, error, info.componentStack);
  }

  private retry = () => {
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (error) {
      return (
        <WorkspaceState
          kind="error"
          title="该模块渲染失败"
          hint={`${error.message.slice(0, 160)}（其它模块仍可正常使用）`}
          action={
            <button type="button" className="ws-btn" onClick={this.retry}>
              重试
            </button>
          }
          testId={`creative-module-error-${this.props.moduleId}`}
        />
      );
    }
    return this.props.children;
  }
}
