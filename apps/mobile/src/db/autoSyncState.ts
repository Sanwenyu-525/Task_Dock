// 节流与重试属于发起同步的配对。切换时保留旧值，直到当前配对实际完成下一轮再写。
import { getDatabase } from "./database";
import { loadConnection, withSyncConnection, type PairedConnection } from "./syncConnection";

const KEY_LAST_SUCCESS = "sync.auto.last_success_at";
const KEY_FAILURES = "sync.auto.failures";
const KEY_NEXT_ATTEMPT = "sync.auto.next_attempt_at";
const KEY_OWNER = "sync.auto.pairing_id";

export interface AutoSyncState {
  connection: PairedConnection | null;
  lastSuccessAt: number;
  nextAttemptAt: number;
  failures: number;
}

export async function readAutoSyncState(): Promise<AutoSyncState> {
  const [connection, rows] = await Promise.all([
    loadConnection(),
    getDatabase().getAllAsync<{ key: string; value: string }>(
      "SELECT key, value FROM kv WHERE key IN (?, ?, ?, ?)",
      [KEY_LAST_SUCCESS, KEY_FAILURES, KEY_NEXT_ATTEMPT, KEY_OWNER],
    ),
  ]);
  const values = new Map(rows.map(({ key, value }) => [key, value]));
  const owner = values.get(KEY_OWNER);
  // 升级前没有归属键，沿用原有计时。旧连接首次写入时以空串标记，与后续配对代号区分。
  const matches = owner === undefined || (connection !== null && (connection.pairingId ?? "") === owner);
  const read = (key: string) => matches ? Number(values.get(key)) || 0 : 0;
  return {
    connection,
    lastSuccessAt: read(KEY_LAST_SUCCESS),
    nextAttemptAt: read(KEY_NEXT_ATTEMPT),
    failures: read(KEY_FAILURES),
  };
}

export function saveAutoSyncState(signal: AbortSignal, state: AutoSyncState): Promise<void> {
  return withSyncConnection(signal, state.connection, async (current) => {
    // 用一条语句原子写入，杜绝新计时与旧归属分开落库。
    await getDatabase().runAsync(
      `INSERT INTO kv (key, value) VALUES (?, ?), (?, ?), (?, ?), (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [
        KEY_LAST_SUCCESS, String(state.lastSuccessAt),
        KEY_FAILURES, String(state.failures),
        KEY_NEXT_ATTEMPT, String(state.nextAttemptAt),
        KEY_OWNER, current.pairingId ?? "",
      ],
    );
  });
}
