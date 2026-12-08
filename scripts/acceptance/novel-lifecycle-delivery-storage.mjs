import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const deliveryDigest = value => createHash("sha256").update(value).digest("hex");

/** 只读磁盘、SQLite 及可选真实 CLI；不生成数据或替代桌面交付动作。 */
export function verifyNovelDeliveryFile(detail, body, { projectId, baseline, readDb, cli }) {
  const { record, chapters } = detail;
  assert.equal(record.projectId, projectId);
  assert.equal(record.projectName, baseline.projectName);
  assert.equal(record.scopeKind, "selection");
  assert.equal(record.chapterCount, 1);
  assert.equal(record.fileExists, true);
  assert.equal(record.format, "txt");
  assert.equal(record.encoding, "utf-8");
  assert.equal(chapters.length, 1);
  const chapter = chapters[0];
  assert.equal(chapter.chapterId, baseline.chapterId);
  assert.equal(chapter.chapterTitle, baseline.chapterTitle);
  assert.equal(chapter.volumeId, baseline.volumeId);
  assert.equal(chapter.volumeTitle, baseline.volumeTitle);
  assert.equal(chapter.position, 0);
  const parts = [baseline.projectName];
  if (baseline.volumeId) parts.push(baseline.volumeTitle);
  parts.push(baseline.chapterTitle, body, "");
  const bytes = readFileSync(record.filePath);
  assert.deepEqual(bytes, Buffer.from(parts.join("\n\n"), "utf8"), "TXT 应逐字节等于实际选中的章节正文");
  assert.equal(record.contentSha256, deliveryDigest(bytes));
  assert.equal(record.byteCount, bytes.length);
  assert.equal(chapter.contentSha256, deliveryDigest(body));
  const revision = readDb(`SELECT chapter_id,revision_no,content,content_sha256 FROM novel_manuscript_revisions
    WHERE project_id=? AND id=?`, projectId, chapter.revisionId);
  assert(revision, "交付清单引用的正文快照必须存在");
  assert.equal(revision.chapter_id, baseline.chapterId);
  assert.equal(revision.revision_no, chapter.revisionNo);
  assert.equal(revision.content, body);
  assert.equal(revision.content_sha256, chapter.contentSha256);
  if (cli) {
    assert.deepEqual(cli("novel", "export", "get", "--project-id", projectId, "--export-id", record.id), detail);
    const snapshot = cli("novel", "revision", "get", "--project-id", projectId, "--revision-id", chapter.revisionId);
    assert.equal(snapshot.chapterId, baseline.chapterId);
    assert.equal(snapshot.content, body);
    assert.equal(snapshot.contentSha256, chapter.contentSha256);
    assert.equal(snapshot.revisionNo, chapter.revisionNo);
  }
  return { exportId: record.id, filePath: record.filePath, sha256: record.contentSha256, bytes: bytes.length,
    revisionId: chapter.revisionId, revisionNo: chapter.revisionNo,
    channels: ["桌面选章导出", "只读 SQLite 与磁盘逐字节核对", ...(cli ? ["真实 CLI export get/revision get"] : [])] };
}
