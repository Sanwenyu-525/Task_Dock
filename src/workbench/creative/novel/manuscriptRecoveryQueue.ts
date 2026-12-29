import { clearManuscriptRecovery, clearSavedManuscriptRecovery, listManuscriptRecoveries, writeManuscriptRecovery, type ManuscriptRecoveryMeta, type ManuscriptRecoveryWrite } from "./manuscriptRecoveryIpc";

const CHECKPOINT_MS = 300;
const viewSessionId = crypto.randomUUID();
type Capture = Omit<ManuscriptRecoveryWrite, "id" | "projectId" | "chapterId" | "sequence">;
type Status = { pending: boolean; error: unknown | null; retained?: {
  id: string; item?: ManuscriptRecoveryMeta;
} };

/** 每个编辑器/章节一条队列；只保留最新字符串引用，不在输入路径做全文复制或哈希。 */
export class ManuscriptRecoveryQueue {
  private editorId = crypto.randomUUID();
  get id() { return this.editorId; }
  private sequence = 0;
  private latest: ManuscriptRecoveryWrite | null = null;
  private acknowledged: ManuscriptRecoveryMeta | null = null;
  private acknowledgedContent: string | null = null;
  private discardThrough: number | null = null;
  private savedContent: string | null = null;
  private running = false;
  private failed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = -Infinity;
  private detached = false;
  private registration: Promise<{ items: ManuscriptRecoveryMeta[] }> | null = null;
  private released = false;

  constructor(readonly projectId: string, readonly chapterId: string, private report: (status: Status) => void) {}

  read() {
    const input = { projectId: this.projectId, chapterId: this.chapterId, editorId: this.id, viewSessionId };
    if (!this.registration) {
      this.registration = listManuscriptRecoveries(input).catch(error => { this.registration = null; throw error; });
      return this.registration;
    }
    return this.registration.then(() => listManuscriptRecoveries(input));
  }

  capture(input: Capture) {
    if (this.detached) return;
    this.latest = { ...input, id: this.id, projectId: this.projectId, chapterId: this.chapterId, sequence: ++this.sequence };
    this.failed = false;
    this.report({ pending: true, error: null });
    this.schedule();
  }

  saved(content: string) {
    this.savedContent = content;
    // 正文成功落库后，清理也必须排在本 id 的所有写入之后。
    this.cancelTimer();
    if (this.latest?.content === content) this.failed = false;
    if (!this.failed) void this.drain();
  }

  retry() { this.failed = false; this.cancelTimer(); void this.drain(); }

  // 唯一不要求正文相同的路径是用户明确丢弃本编辑器当前修改。
  discard() {
    if (!this.latest) return;
    this.discardThrough = this.sequence;
    this.savedContent = null;
    this.failed = false; this.cancelTimer(); void this.drain();
  }

  detach() {
    this.detached = true;
    this.cancelTimer();
    if (!this.running) void this.release();
  }

  private async release() {
    if (this.released || !this.registration) return;
    this.released = true;
    try {
      await this.registration;
      await listManuscriptRecoveries({ projectId: this.projectId, chapterId: this.chapterId, releaseEditorId: this.id, viewSessionId });
    } catch { /* 释放失败只会保留副本；窗口生命周期清理仍会收回所有权。 */ }
    finally { this.latest = null; this.savedContent = null; this.acknowledged = null; this.acknowledgedContent = null; }
  }

  private cancelTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule() {
    if (this.running || this.timer !== null || this.failed || this.detached) return;
    const wait = this.detached ? 0 : Math.max(0, CHECKPOINT_MS - (Date.now() - this.startedAt));
    if (wait === 0) void this.drain();
    else this.timer = setTimeout(() => { this.timer = null; void this.drain(); }, wait);
  }

  // 不能下一次写入就覆盖这份不相同/清理未确认的旧恢复副本。退役旧 ID，
  // 将在途期间较新的输入转到新会话；保留记录原内容和序号。
  private async retainAndRotate(snapshot: ManuscriptRecoveryWrite) {
    const old = this.acknowledged!;
    let item: ManuscriptRecoveryMeta | undefined;
    try {
      const result = await listManuscriptRecoveries({ projectId: this.projectId, chapterId: this.chapterId,
        releaseEditorId: this.id, viewSessionId });
      item = result.items.find(row => row.id === old.id && row.sequence === old.sequence);
    } catch { /* 未确认释放/清理结果，也不再操作旧 id。 */ }
    if (this.detached) return;
    const pending = this.latest && this.latest !== snapshot && this.latest.content !== this.savedContent &&
      (this.discardThrough === null || this.latest.sequence > this.discardThrough) ? this.latest : null;
    this.editorId = crypto.randomUUID(); this.sequence = 0;
    this.registration = null; this.released = false; this.startedAt = -Infinity;
    this.acknowledged = null; this.acknowledgedContent = null; this.discardThrough = null;
    this.latest = pending ? { ...pending, id: this.id, sequence: ++this.sequence } : null;
    this.report({ pending: this.latest !== null, error: null, retained: { id: old.id, item } });
  }

  private async drain() {
    if (this.running || this.failed || this.detached) return;
    const snapshot = this.latest;
    if (!snapshot) return;
    this.running = true;
    let writingCheckpoint = false;
    try {
      if (!this.registration) await this.read();
      else await this.registration;
      if (this.detached) return;
      const discarded = this.discardThrough !== null && snapshot.sequence <= this.discardThrough;
      if (discarded || snapshot.content === this.savedContent) {
        if (this.acknowledged) {
          const ack = this.acknowledged;
          const input = { projectId: this.projectId, chapterId: this.chapterId,
            id: this.id, editorId: this.id, expectedSequence: ack.sequence };
          if (discarded) await clearManuscriptRecovery(input);
          else {
            // ACK 对应的原文必须是本次成功保存的正文，不能以最新草稿逻辑相等来删旧检查点。
            if (this.acknowledgedContent !== snapshot.content) {
              await this.retainAndRotate(snapshot);
              return;
            }
            try {
              await clearSavedManuscriptRecovery({ ...input,
                expectedFormalSha256: ack.contentSha256, expectedRecoverySha256: ack.contentSha256 });
            } catch {
              // 无法原子核验相同内容时宁可保留旧副本；实际正文已保存的结果不变。
              await this.retainAndRotate(snapshot);
              return;
            }
          }
          this.acknowledged = null; this.acknowledgedContent = null;
        }
        if (this.latest === snapshot) this.latest = null;
        if (discarded && (!this.latest || this.latest.sequence > this.discardThrough!)) this.discardThrough = null;
      } else if (this.acknowledged?.sequence !== snapshot.sequence) {
        this.startedAt = Date.now();
        writingCheckpoint = true;
        this.acknowledged = await writeManuscriptRecovery(snapshot);
        this.acknowledgedContent = snapshot.content;
      }
      this.report({ pending: this.latest !== null && this.latest.sequence !== this.acknowledged?.sequence, error: null });
    } catch (error) {
      // Only the failed version should wait for a manual retry. Newer input already queued can still be checkpointed.
      const formallySavedWhileWriting = writingCheckpoint && this.savedContent === snapshot.content;
      this.failed = this.latest === snapshot && !formallySavedWhileWriting;
      this.report({ pending: true, error: this.failed ? error : null });
    } finally {
      this.running = false;
      if (this.detached) void this.release();
      if (!this.failed && this.latest && (this.latest.content === this.savedContent ||
        (this.discardThrough !== null && this.latest.sequence <= this.discardThrough) ||
        this.latest.sequence !== this.acknowledged?.sequence)) this.schedule();
    }
  }
}
