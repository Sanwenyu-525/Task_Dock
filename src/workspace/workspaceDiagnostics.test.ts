// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { setDiagnosticTransport, type DiagnosticInput } from "../lib/diagnostics";
import "./workspaceEntry";

vi.mock("./WorkspaceApp", () => ({ default: () => null }));
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render: vi.fn() }) }));
vi.mock("../lib/featureRegistry", () => ({ installFeatureRegistry: vi.fn() }));
vi.mock("../lib/dragCursorSession", () => ({ installNativeDragBridge: vi.fn() }));
vi.mock("../workbench/windowFrame", () => ({ initWorkbenchWindowFrame: () => () => {} }));
vi.mock("../store/useAgentOperationsStore", () => ({ ensureAgentOperationSync: vi.fn() }));
vi.mock("../services/agentOperationRefresh", () => ({
  ensureAgentOperationBusinessRefresh: vi.fn(),
  disposeAgentOperationBusinessRefresh: vi.fn(),
}));
vi.mock("../lib/errorReport", () => ({ reportError: vi.fn() }));

it("工作台入口采集回调异常与未处理的 Promise，并在 pagehide 上报本窗口事件", () => {
  window.history.replaceState(null, "", "/workspace.html");
  const delivered: DiagnosticInput[] = [];
  setDiagnosticTransport(async (batch) => { delivered.push(...batch); });
  try {
    const error = new Error("workbench callback");
    window.dispatchEvent(new ErrorEvent("error", { error }));
    window.dispatchEvent(new ErrorEvent("error", { error }));
    // jsdom 没有 PromiseRejectionEvent 构造器，使用相同的 reason 属性。
    const rejection = Object.assign(new Event("unhandledrejection"), {
      reason: new Error("workbench promise"),
    });
    window.dispatchEvent(rejection);
    window.dispatchEvent(new Event("pagehide"));
    expect(delivered.map(({ action, window_id }) => [action, window_id])).toEqual([
      ["uncaught_error", "workspace"],
      ["unhandled_rejection", "workspace"],
    ]);
  } finally {
    setDiagnosticTransport(null);
    window.history.replaceState(null, "", "/");
  }
});
