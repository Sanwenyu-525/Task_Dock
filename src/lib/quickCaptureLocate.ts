//! 快速捕获建任务后的查看入口统一定位到工作台。
import { openWorkbenchTarget } from "../components/capsule/actions";

export function viewTaskFromQuickCapture(id: string, _title: string): void {
  void openWorkbenchTarget({ tab: "tasks", taskId: id });
}
