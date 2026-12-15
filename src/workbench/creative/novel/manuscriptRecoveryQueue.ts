import { clearManuscriptRecovery, listManuscriptRecoveries, writeManuscriptRecovery, type ManuscriptRecoveryMeta, type ManuscriptRecoveryWrite } from "./manuscriptRecoveryIpc";

const CHECKPOINT_MS = 300;
const viewSessionId = crypto.randomUUID();
type Capture = Omit<ManuscriptRecoveryWrite, "id" | "projectId" | "chapterId" | "sequence">;
type Status = { pending: boolean; error: unknown | null };

/** 每个编辑器/章节一条队列；只保留最新字符串引用，不在输入路径做全文复制或哈希。 */
export class ManuscriptRecoveryQueue {
  readonly id = crypto.randomUUID();
  private sequence = 0;
  private latest: ManuscriptRecoveryWrite | null = null;
  private acknowledged: ManuscriptRecoveryMeta | null = null;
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

  discard() { if (this.latest) this.saved(this.latest.content); }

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
    finally { this.latest = null; this.savedContent = null; this.acknowledged = null; }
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
      if (snapshot.content === this.savedContent) {
        if (this.acknowledged) {
          await clearManuscriptRecovery({ projectId: this.projectId, chapterId: this.chapterId,
            id: this.id, editorId: this.id, expectedSequence: this.acknowledged.sequence });
          this.acknowledged = null;
        }
        if (this.latest === snapshot) this.latest = null;
      } else if (this.acknowledged?.sequence !== snapshot.sequence) {
        this.startedAt = Date.now();
        writingCheckpoint = true;
        this.acknowledged = await writeManuscriptRecovery(snapshot);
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
        this.latest.sequence !== this.acknowledged?.sequence)) this.schedule();
    }
  }
}
