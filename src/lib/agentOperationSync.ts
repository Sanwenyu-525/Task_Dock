import { onAgentOperationChanged, onAgentOperationsDirty, type AgentOperation } from "./bridge";
import { createSubscriptionScope } from "./subscriptions";

/** 单窗只有一个读游标的调度器。跨进程通知只唤醒它，操作内容一律从数据库读取。 */
export function startAgentOperationSync(
  sync: () => Promise<void>,
  ingest: (operation: AgentOperation) => void,
  setSubscribed: (subscribed: boolean) => void,
): () => void {
  const scope = createSubscriptionScope();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let wakePending = false;
  const visible = () => document.visibilityState !== "hidden";

  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(read, delay);
  }

  async function read() {
    if (scope.closed || !visible()) return;
    reading = true;
    wakePending = false;
    try {
      await sync();
    } finally {
      reading = false;
      // 读取期间 CLI 可能已经提交下一状态，立即补读一次。普通空闲期低频补漏。
      if (!scope.closed && visible()) schedule(wakePending ? 0 : 4000);
    }
  }

  function wake() {
    if (scope.closed || !visible() || wakePending) return;
    wakePending = true;
    if (!reading) schedule(0);
  }

  function onVisibilityChange() {
    if (visible()) wake();
    else {
      clearTimeout(timer);
      wakePending = false;
    }
  }

  void scope.add(onAgentOperationChanged((operation) => {
    if (!scope.closed) ingest(operation);
  })).then((ok) => {
    if (!scope.closed) setSubscribed(ok);
  });
  void scope.add(onAgentOperationsDirty(wake));
  document.addEventListener("visibilitychange", onVisibilityChange);
  wake();
  return () => {
    scope.dispose();
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
