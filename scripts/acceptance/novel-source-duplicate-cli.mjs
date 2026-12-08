import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Verify different preview requests against real CLI workers and one isolated SQLite database. */
export async function verifyDuplicateImportsWithCli({ runDir, invoke, source, query, until }) {
  const book = invoke(['project', 'create', '--name', '跨目录导入验收', '--kind', 'novel', '--dir-mode', 'metadata_only']).project.id;
  const scoped = (action, payload, options) => source(action, payload, { ...options, project: book });
  const body = '第一章 回到码头\n\n她发现原件始终在登记簿之外。\n';

  async function register(folder, files) {
    const location = path.join(runDir, folder);
    mkdirSync(location);
    for (const [name, content] of files) writeFileSync(path.join(location, name), content, 'utf8');
    const root = scoped('root-save', { draft: { folderPath: location, enabled: true } });
    const { scan } = scoped('scan-start', { rootId: root.id, mode: 'full' });
    const result = await until(() => {
      const status = scoped('scan-status', { scanId: scan.id });
      return ['queued', 'running'].includes(status.status) ? null : status;
    }, '去重验收来源扫描');
    assert.equal(result.status, 'succeeded');
    const items = scoped('file-list', { rootId: root.id }).items;
    assert.equal(items.length, files.length);
    return items;
  }

  function preview(files) {
    const request = { mode: 'chapter_files', selections: files.map(file => ({ fileId: file.id })) };
    return { ...scoped('import-preview', { request }), request };
  }

  const apply = (plan, options) => scoped('import-apply', {
    planId: plan.planId, planHash: plan.planHash, request: plan.request, confirm: true,
  }, options);
  const read = () => query(`SELECT c.id,c.title,c.content,p.source_file_id,p.relative_path,p.last_imported_source_hash
    FROM novel_chapters c JOIN novel_chapter_source_provenance p ON p.chapter_id=c.id AND p.project_id=c.project_id
    WHERE c.project_id=? ORDER BY c.sort_order,c.id`, book);

  const first = await register('导入时的目录', [['第1章 原文件.txt', body], ['第2章 第二个文件名.txt', body]]);
  const second = await register('另一来源目录', [['另一个发送文件名.md', body]]);
  const initial = preview(first);
  const parallel = preview(second);
  assert.deepEqual([initial.summary.create, initial.summary.skip, parallel.summary.create], [1, 1, 1]);
  assert.equal(initial.items.find(item => item.action === 'skip').matchKind, 'duplicate_source_content');
  const applied = apply(initial);
  assert.deepEqual([applied.created, applied.skipped], [1, 1]);
  apply(parallel, { error: /stale|变化|重新预览/ });
  assert.equal(query('SELECT COUNT(*) AS n FROM novel_chapters WHERE project_id=?', book)[0].n, 1);
  const [original] = read();
  const version = invoke(['novel', 'chapter', 'get', '--project-id', book, '--chapter-id', original.id]);
  const edited = `${body}\n作者后来在工作台续写了这一段。`;
  invoke(['novel', 'chapter', 'update-content', '--project-id', book, '--chapter-id', original.id,
    '--content', edited, '--expected-revision', String(version.revision), '--request-id', randomUUID()]);
  const fresh = preview(second);
  assert.deepEqual([fresh.summary.create, fresh.summary.skip], [0, 1]);
  assert.equal(fresh.items[0].matchKind, 'duplicate_content');
  assert.equal(fresh.items[0].chapterId, original.id);
  const ignored = apply(fresh);
  assert.deepEqual([ignored.created, ignored.updated, ignored.linked, ignored.skipped], [0, 0, 0, 1]);
  assert.deepEqual(read().map(row => ({ ...row })), [{ ...original, content: edited }]);
  return { chapterId: original.id, stalePlanRejected: true, changedDraftPreserved: true, initialSourcePreserved: true };
}
