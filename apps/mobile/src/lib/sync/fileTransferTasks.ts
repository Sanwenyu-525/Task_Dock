// 页面只订阅结果；任务不随页面卸载取消。退后台暂停，恢复由用户明确发起。
import { File } from "expo-file-system";

import {
  claimFileTransfer, createFileTransfer, getFileTransfer, listFileTransfers, pauseQueuedFileTransfers, updateFileTransfer,
  type FileTransferTask,
} from "../../db/fileTransfers";
import { loadConnection, readToken, type PairedConnection } from "../../db/syncConnection";
import { AppError, describeError } from "../errors";
import { deriveSyncKey } from "./crypto";
import { downloadRemoteFile, reconcileDownloadTarget, uploadLocalFile } from "./fileIo";
import { createFileClient, type FileClient, type RemoteFile } from "./files";
import { normalizeTlsFingerprint } from "./pairing";
import { createSecureFetch } from "./secureFetch";

/** 地址、桌面实例、设备授权和证书任一变化都不能把旧任务投向新连接。 */
export function fileTransferIdentity(meta: PairedConnection): string {
  const pin = normalizeTlsFingerprint(meta.tlsFingerprint);
  if (!meta.instanceId || !meta.deviceId || !pin || !meta.baseUrl.startsWith("https://")) {
    throw new AppError("validation", "配对身份不完整，请重新扫码配对");
  }
  return JSON.stringify([meta.baseUrl, meta.instanceId, meta.deviceId, pin, meta.pairedAt]);
}

interface Dependencies {
  connection: typeof loadConnection;
  token: typeof readToken;
  client: (meta: PairedConnection, token: string) => Promise<FileClient>;
}

const production: Dependencies = {
  connection: loadConnection,
  token: readToken,
  client: async (meta, token) => createFileClient({
    baseUrl: meta.baseUrl, token, syncKey: await deriveSyncKey(token),
    fetchImpl: createSecureFetch({ pin: meta.tlsFingerprint }),
  }),
};

export function createFileTransferCoordinator(deps: Dependencies = production) {
  const listeners = new Set<(id?: string) => void>();
  let foreground = false;
  let running: Promise<void> | null = null;
  let startRequested = false;
  let pausing: Promise<void> = Promise.resolve();
  let active: { id: string; client: FileClient | null; stop: "paused" | "cancelled" | null } | null = null;
  const notify = (id?: string) => listeners.forEach((listener) => { try { listener(id); } catch { /* 展示订阅不能影响任务结果。 */ } });
  const save = async (id: string, patch: Parameters<typeof updateFileTransfer>[1], states?: Parameters<typeof updateFileTransfer>[2]) => {
    await updateFileTransfer(id, patch, states);
    notify(id);
  };
  const identity = async () => {
    const meta = await deps.connection();
    if (!meta) throw new AppError("validation", "尚未配对，请先与桌面端配对");
    return { meta, value: fileTransferIdentity(meta) };
  };
  const assertIdentity = async (expected: string) => {
    const current = await identity();
    if (current.value !== expected) throw new AppError("validation", "当前配对与原任务不同，请恢复原配对后继续");
    return current;
  };

  async function execute(task: FileTransferTask): Promise<void> {
    const operation = { id: task.id, client: null as FileClient | null, stop: null as "paused" | "cancelled" | null };
    active = operation;
    const stopped = () => operation.stop !== null || !foreground;
    const assertActive = () => {
      if (stopped()) throw new AppError("network", "传输已暂停", undefined, "cancelled");
    };
    let claimed = false;
    try {
      claimed = await claimFileTransfer(task.id);
      if (!claimed) return;
      notify(task.id);
      const { meta, value } = await identity();
      if (value !== task.identity) throw new AppError("validation", "当前配对与原任务不同，请恢复原配对后继续");
      const token = await deps.token();
      if (!token) throw new AppError("validation", "本机配对令牌不可用，请重新配对");
      if ((await identity()).value !== task.identity) throw new AppError("validation", "配对已变化，请恢复原配对后继续");
      assertActive();
      const client = await deps.client(meta, token);
      operation.client = client;
      assertActive();
      // 下载写完但结果落库前进程退出：先按大小与摘要认领，避免重复下载或误删完整文件。
      if (task.kind === "download" && task.localUri && task.remote) {
        if (await reconcileDownloadTarget(task.localUri, task.remote) === "complete") {
          await save(task.id, { state: "completed", done: task.remote.chunks, total: task.remote.chunks, error: null });
          return;
        }
        await save(task.id, { localUri: null });
      }
      const progress = (done: number, total: number) => save(task.id, { done, total });
      if (task.kind === "upload") {
        const remote = await uploadLocalFile(
          client, new File(task.sourceUri!), progress, stopped, task.name,
          async (file) => { await save(task.id, { remoteId: file.id, remote: file, total: file.chunks }); },
          { clientTransferId: task.id, size: task.size },
        );
        // 完成响应已确认时以远端事实为准，取消不能把成功改写为失败。
        await save(task.id, { state: "completed", remoteId: remote.id, remote, done: remote.chunks, total: remote.chunks, error: null });
      } else {
        if (!task.remote || !task.directoryUri) throw new AppError("validation", "下载记录缺少接收位置，请重新选择");
        assertActive();
        const localUri = await downloadRemoteFile(client, task.remote, task.directoryUri, progress, stopped,
          async (uri) => { await save(task.id, { localUri: uri }); });
        await save(task.id, { state: "completed", localUri, done: task.remote.chunks, total: task.remote.chunks, error: null });
      }
    } catch (error) {
      const state = operation.stop ?? (!foreground ? "paused" : "failed");
      // 用户可能已将取消的任务重新排队；旧请求只结算自己认领的那次执行。
      await save(task.id, { state, error: state === "cancelled"
        ? "已取消；远端完成状态可能尚未确认，可点重试核对" : describeError(error) },
        claimed ? ["running", "cancelled"] : ["queued"]);
    } finally {
      if (active === operation) active = null;
    }
  }

  function start(): void {
    if (!foreground) return;
    if (running) { startRequested = true; return; }
    running = (async () => {
      while (foreground) {
        const next = (await listFileTransfers()).find((task) => task.state === "queued" && !task.hidden);
        if (!next) break;
        await execute(next);
      }
    })().finally(() => {
      running = null;
      if (startRequested) { startRequested = false; start(); }
    });
    // 数据层失败保留任务供手动恢复，并通过订阅驱动页面重新读库。
    void running.catch(() => notify());
  }

  return {
    subscribe(listener: (id?: string) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async list() { return listFileTransfers(); },
    async get(id: string) { return getFileTransfer(id); },
    async enqueueUpload(input: { uri: string; name: string; size: number }, expectedIdentity: string) {
      const { value } = await assertIdentity(expectedIdentity);
      const task = await createFileTransfer({ identity: value, kind: "upload", name: input.name, size: input.size, sourceUri: input.uri });
      notify(task.id); start(); return task;
    },
    async enqueueDownload(remote: RemoteFile, directoryUri: string, expectedIdentity: string) {
      const { value } = await assertIdentity(expectedIdentity);
      const task = await createFileTransfer({ identity: value, kind: "download", name: remote.name, size: remote.size, remote, directoryUri });
      if (task.state === "completed") {
        if (task.hidden) await save(task.id, { hidden: false });
      } else if (!["queued", "running"].includes(task.state) || task.hidden) {
        await save(task.id, { state: "queued", hidden: false, error: null, directoryUri });
      }
      notify(task.id); start(); return task;
    },
    async resume(id: string) {
      const task = await getFileTransfer(id);
      if (!task || task.state === "running" || task.state === "completed") return;
      const { value } = await identity();
      if (task.identity !== value) throw new AppError("validation", "当前配对与原任务不同，请恢复原配对后继续");
      await save(id, { state: "queued", hidden: false, error: null }, ["paused", "failed", "cancelled"]); start();
    },
    async cancel(id: string) {
      if (active?.id === id) { active.stop = "cancelled"; active.client?.cancel(); }
      else {
        const task = await getFileTransfer(id);
        if (task?.state === "completed") return;
        if (task?.kind === "download" && task.localUri && task.remote) {
          const result = await reconcileDownloadTarget(task.localUri, task.remote);
          if (result === "complete") {
            await save(id, { state: "completed", error: null });
            return;
          }
          await save(id, { localUri: null });
        }
      }
      await save(id, { state: "cancelled", error: "已取消；可点重试核对远端状态" }, ["queued", "running", "paused", "failed", "cancelled"]);
    },
    async recordOpenFailure(uri: string, error: string, unavailable = false) {
      for (const task of await listFileTransfers()) {
        if (task.localUri !== uri) continue;
        // 明确不可读才撤销打开入口。旧 URI 不进入清理，SAF 权限可能只是暂时失效。
        await save(task.id, unavailable
          ? { state: "failed", localUri: null, done: 0, error }
          : { error });
      }
    },
    async hideRemote(remote: RemoteFile, expectedIdentity: string) {
      const { value } = await assertIdentity(expectedIdentity);
      const task = await createFileTransfer({ identity: value, kind: "download", name: remote.name, size: remote.size, remote, hidden: true });
      if (active?.id === task.id) { active.stop = "cancelled"; active.client?.cancel(); }
      await save(task.id, { hidden: true });
      await save(task.id, { state: "cancelled" }, ["queued", "running", "paused", "failed", "cancelled"]);
    },
    setForeground(value: boolean) {
      foreground = value;
      if (!value && active && active.stop !== "cancelled") { active.stop = "paused"; active.client?.cancel(); }
      if (!value) {
        pausing = pauseQueuedFileTransfers().then(() => notify());
        void pausing.catch(() => notify());
      }
      // 回到前台不会自动继续暂停/失败任务；只执行当前会话明确排队的请求。
      if (value) void pausing.then(start).catch(() => notify());
    },
    async drain() {
      await pausing;
      while (running) await running;
    },
  };
}

export const fileTransferTasks = createFileTransferCoordinator();
