//! 渲染异常兜底（React Error Boundary），主窗口与独立小窗口共用。
//!
//! 定位：最后一道防线，只处理 **组件渲染/生命周期异常**；业务请求失败仍由各模块
//! 的 `reportError` / 内联错误状态负责。
//!
//! 安全边界：界面只展示审查过的通用文案与重试入口，**不展示** `error.message`、
//! 组件堆栈或任何原始异常文本；原始错误写 console 与诊断日志（已脱敏）。
//! 小窗口（快速捕获/通知/右键菜单）使用 `variant="compact"`，避免把主窗口完整
//! 错误页塞进悬浮窗；不会自动重载，也不改变业务数据。
//!
//! 诊断归属：渲染异常在 `getDerivedStateFromError` 中先声明归属（`markLogged`），
//! 这样 React 19 随后通过 `window.onerror` 上报同一实例时，全局处理器会跳过，
//! 保证「一次渲染失败只有一条主要诊断事件（带窗口 + 作用域）」。

import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { logEvent, markLogged } from "../lib/diagnostics";
import { bootReady, markRenderTakeover } from "../boot/bootProtocol";

interface Props {
  children: ReactNode;
  /** 便于多窗口区分诊断来源（主窗口/快速捕获等），只进日志与通用文案 */
  scope?: string;
  /** full = 主窗口完整兜底；compact = 小型悬浮窗口/内容区轻量兜底（内联样式） */
  variant?: "full" | "compact";
  /**
   * 恢复键：变化时自动清除错误并重新渲染子树。
   *
   * 用于「单个内容区异常不拖垮整个外壳」：内容区边界传入当前页面标识，
   * 用户切到其它页面（或点重试）即可恢复，不需要重载整个窗口。
   * 只在**已捕获错误**时重置，正常渲染不做任何额外 setState。
   */
  resetKey?: unknown;
  /** 出错模块的可读名称（静态文案，例如当前页面名），仅用于兜底提示 */
  label?: string;
}

interface State {
  error: Error | null;
  attempt: number;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    // 先声明归属：避免 React 19 之后把同一异常再交给 window.onerror 时被二次记录。
    markLogged(error);
    // 启动看门狗归属（协议 §4.1）：渲染异常已被本边界接管，属于「React 仍活着」，
    // 不得被预 React 看门狗误判为致命启动失败。标记写在错误实例上，React 19 之后
    // 通过 window.onerror/reportError 上报同一实例时看门狗可直接识别。
    markRenderTakeover(error);
    return { error };
  }

  componentDidUpdate(prevProps: Props) {
    // 页面/作用域切换即恢复：错误状态不跨页面残留，也不自动重试造成循环。
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, attempt: 0 });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 启动协议接管信号（tmp/acceptance/startup-experience-v1/BOOT_PROTOCOL.md §3）：
    // 渲染异常被边界捕获说明 React 仍活着、错误 UI 已接管渲染 —— 对预 React 启动
    // 占位而言等同 ready（移除占位、露出错误 + 重试界面），不是 fail（fail 只用于
    // React 完全无法渲染的致命失败）。bootReady 幂等且无 watchdog API 时安全 no-op
    // （小窗口、jsdom 均不会误伤 DOM）。
    try {
      bootReady();
    } catch {
      // ignore
    }
    // 处理器自身不能抛出异常：日志失败也不能影响兜底渲染。
    // 保留 console（最终兜底）：诊断管道自身不可用（IPC 失效/队列丢弃）时，
    // 渲染树崩溃仍必须有一条 stderr 出口；原始对象与堆栈只进 console，不进入 DOM。
    try {
      console.error("[error-boundary]", this.props.scope ?? "main", error, info.componentStack);
    } catch {
      // ignore
    }
    try {
      // 诊断事件只带可读上下文：作用域 + 页面标签 + 异常类型/文案（Rust 端再次脱敏）。
      // 组件堆栈不进日志（体积大且包含源码路径），需要时看 console。
      logEvent({
        level: "ERROR",
        module: "ui",
        action: "render",
        event: "failed",
        status: "failed",
        error_code: "UI_RENDER_ERROR",
        error_category: "unknown",
        component: this.props.scope ?? "main",
        message: `${error.name || "Error"}: ${error.message || "渲染异常"}`,
        metadata: this.props.label ? { route: this.props.label } : undefined,
      });
    } catch {
      // ignore
    }
  }

  private retry = () => {
    this.setState((s) => ({ error: null, attempt: s.attempt + 1 }));
  };

  render() {
    const { error, attempt } = this.state;
    if (!error) return this.props.children;

    const retried = attempt > 0 ? `已重试 ${attempt} 次。` : "";

    if (this.props.variant === "compact") {
      return (
        <div
          role="alert"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "var(--space-2)",
            height: "100%",
            padding: 12,
            boxSizing: "border-box",
            color: "var(--text-secondary)",
            fontSize: "var(--font-size-caption)",
            textAlign: "center",
            background: "transparent",
          }}
        >
          <div style={{ color: "var(--text-primary)", fontWeight: 600 }}>
            {this.props.label ? `「${this.props.label}」暂时无法显示` : "界面暂时不可用"}
          </div>
          <div>已停止渲染以保护当前内容。{retried}可重试，或切换到其它页面。</div>
          <button
            type="button"
            onClick={this.retry}
            style={{
              padding: "var(--space-1) var(--space-3)",
              fontSize: "var(--font-size-caption)",
              borderRadius: "var(--radius-base, 8px)",
              border: "1px solid var(--border-subtle, rgba(128,128,128,0.3))",
              background: "var(--surface-raised, rgba(128,128,128,0.12))",
              color: "var(--text-primary)",
              cursor: "pointer",
            }}
          >
            重试
          </button>
        </div>
      );
    }

    return (
      <div className="empty-state error-boundary" role="alert">
        <AlertTriangle size={32} className="empty-state-icon" aria-hidden="true" />
        <div className="empty-title">界面渲染失败</div>
        <p className="empty-hint">
          当前界面遇到异常，已停止渲染以保护数据。可以重试加载；若持续失败，请重启应用后反馈日志。
          {retried}
        </p>
        <button type="button" className="btn primary" onClick={this.retry}>
          重试加载
        </button>
      </div>
    );
  }
}
