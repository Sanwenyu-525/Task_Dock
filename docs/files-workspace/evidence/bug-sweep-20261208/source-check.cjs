// Read-only Node harness: current path/cache code with controlled bridge responses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { setImmediate: tick } = require('node:timers/promises');

const B = '\\';
const share = B + B + 'server' + B + 'share';
const extended = B + B + '?' + B + 'UNC' + B + 'server' + B + 'share';
const pending = [];
const bridge = {
  fsDirSignature: async () => ({ exists: true, isDir: true, modifiedMs: 1 }),
  fsListDir: (_path, _hidden, offset) => new Promise((resolve, reject) => pending.push({ offset, resolve, reject })),
};
const load = (path, names, imports = {}) => {
  const keys = Object.keys(imports);
  const source = fs.readFileSync(path, 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export type \{[^\n]+\r?\n/gm, '')
    .replace(/^export (?=(?:const|function|async|class|interface|type)\b)/gm, '');
  return new Function(...keys, `${stripTypeScriptTypes(source, { mode: 'transform' })}\nreturn {${names.join(',')}};`)(...Object.values(imports));
};
const pathUtils = load('src/lib/filesWorkspace/pathUtils.ts', ['parentOf', 'isSubPath', 'joinPath']);
const { getDirState, loadDir, loadAllDir, loadMore, refreshDir, DirLoadAbortedError, PAGING_STALLED } = load(
  'src/lib/filesWorkspace/dirCache.ts',
  ['getDirState', 'loadDir', 'loadAllDir', 'loadMore', 'refreshDir', 'DirLoadAbortedError', 'PAGING_STALLED'],
  { ...bridge, joinPath: pathUtils.joinPath, listen: async () => () => {} },
);
const listing = (names, hasMore = false) => ({ entries: names.map(name => ({ name })), scanned: names.length, nextOffset: names.length, hasMore });
const namesAt = path => getDirState(path, false).listing?.map(entry => entry.name);

async function main() {
  for (const root of [share, extended]) {
    assert.equal(pathUtils.parentOf(root + B + 'dir'), root);
    assert.equal(pathUtils.parentOf(root + B), null);
  }
  assert.equal(pathUtils.isSubPath('D:' + B, 'd:/目录/文件.txt'), true);
  assert.equal(pathUtils.isSubPath('D:' + B, 'D:' + B), false);
  assert.equal(pathUtils.isSubPath('D:' + B, 'E:/文件.txt'), false);
  assert.equal(pathUtils.isSubPath('', share), false);
  console.log('8 path assertions passed');

  let path = 'D:/refresh';
  const old = refreshDir(path, false);
  loadDir(path, false, true);
  pending.pop().resolve(listing(['event']));
  await tick();
  pending.pop().resolve(listing(['old']));
  assert.equal(await old, false);
  const next = refreshDir(path, false);
  pending.pop().resolve(listing(['new']));
  assert.equal(await next, true);
  assert.deepEqual(namesAt(path), ['new']);
  console.log('PASS: refresh works after superseded request settles');

  path = 'D:/stall';
  const first = refreshDir(path, false);
  pending.pop().resolve(listing(['partial'], true));
  await first;
  loadMore(path, false);
  pending.pop().resolve({ ...listing([], true), nextOffset: 1 });
  await tick();
  assert.equal(getDirState(path, false).error, PAGING_STALLED);
  const all = loadAllDir(path, false);
  const restart = pending.pop();
  assert.equal(restart.offset, 0);
  restart.resolve(listing(['one', 'two']));
  assert.deepEqual((await all).entries.map(entry => entry.name), ['one', 'two']);
  console.log('PASS: stalled pagination cannot masquerade as full selection');

  path = 'D:/old-error';
  const failing = loadAllDir(path, false);
  const failure = pending.pop();
  const refreshed = refreshDir(path, false, true);
  pending.pop().resolve(listing(['current']));
  await refreshed;
  const rejected = assert.rejects(failing, DirLoadAbortedError);
  failure.reject(new Error('stale failure'));
  await rejected;
  assert.deepEqual(namesAt(path), ['current']);
  assert.equal(getDirState(path, false).error, null);
  console.log('PASS: stale failure cannot overwrite a newer result');

  path = 'D:/evicted';
  loadDir(path, false);
  const evicted = pending.pop();
  for (let i = 0; i < 33; i++) {
    const done = refreshDir(`D:/eviction-${i}`, false);
    pending.pop().resolve(listing([]));
    await done;
  }
  loadDir(path, false);
  const revisited = pending.pop();
  assert.ok(revisited);
  evicted.resolve(listing(['stale']));
  await tick();
  assert.equal(getDirState(path, false).loading, true);
  assert.equal(getDirState(path, false).listing, null);
  revisited.resolve(listing(['current']));
  await tick();
  assert.deepEqual(namesAt(path), ['current']);
  console.log('PASS: an evicted in-flight directory can be loaded again');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
