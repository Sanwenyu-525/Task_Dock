import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const sha256 = value => createHash("sha256").update(value).digest("hex");
const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
};

/** 在长期流程的同一隔离项目上执行；SQL 仅准备背景章，关键业务全部走真实桌面。 */
export async function verifyLargeDirectory({ driver, project, openManuscript, button, visible, until, cliPath }) {
  assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "必须由独立桌面启动器运行");
  assert.equal(driver.evidence.projectId, project.id, "必须复用长期流程的隔离项目");
  assert(cliPath && driver.restart && driver.pickDirectory, "需要当前构建 CLI、正常重开和原生目录选择器");
  const runDir = realpathSync(driver.runDir);
  const dataDir = realpathSync(driver.dataDir);
  const database = realpathSync(path.join(dataDir, "task-dock.db"));
  assert(inside(path.resolve("tmp/acceptance"), runDir) && inside(runDir, dataDir) && inside(dataDir, database),
    "仅允许本仓库 tmp/acceptance 下本轮实例的数据目录");
  const page = () => driver.page;
  const rpc = (command, args = {}) => driver.rpc(page(), command, { projectId: project.id, ...args });
  const sql = (statement, ...args) => driver.read(statement, project.id, ...args).map(row => ({ ...row }));
  const nav = () => page().getByRole("navigation", { name: "工作空间模块", exact: true });
  const dialog = name => page().getByRole("dialog", { name, exact: true });
  const search = () => page().getByRole("searchbox", { name: "搜索卷名或章节名", exact: true });
  const chapterTitle = id => page().locator(`[data-chapter-drag-id=${JSON.stringify(id)}] .manuscript-chapter-title`);
  const allChapters = () => sql("SELECT * FROM novel_chapters WHERE project_id=? ORDER BY id");
  const oldChapters = allChapters();
  assert(oldChapters.length >= 116, "必须先完成既有 116 章长期流程");
  const oldActiveCount = sql("SELECT COUNT(*) AS n FROM novel_active_chapters WHERE project_id=?")[0].n;
  const exports = () => sql("SELECT * FROM novel_exports WHERE project_id=? ORDER BY id");
  const manifests = () => sql("SELECT * FROM novel_export_chapters WHERE project_id=? ORDER BY export_id,position");
  const oldExports = exports();
  const oldManifests = manifests();
  assert.equal(oldExports.length, 2, "必须保留既有两批选章交付");
  const oldFiles = await Promise.all(oldExports.map(async row => {
    const { record } = await rpc("novel_export_get", { exportId: row.id });
    assert(inside(dataDir, realpathSync(record.filePath)), "只读取本轮交付文件");
    return { id: row.id, file: record.filePath, sha256: sha256(readFileSync(record.filePath)) };
  }));
  const oldVersions = sql("SELECT * FROM novel_manuscript_revisions WHERE project_id=? ORDER BY id");
  const token = randomUUID().slice(0, 8);
  const volumeTitle = `大目录验收卷·${token}`;
  const sourceTitle = `第九千九百九十九章 目录末章·${token}`;
  const filename = `${sourceTitle}.txt`;
  const sourceBody = `独立合成来源副本 ${token}\n${"潮汐记录与灯塔航线，供大目录原生验收。\n".repeat(140)}末章原稿。`;
  const sourceOriginal = path.join(runDir, `large-directory-source-original-${token}.txt`);
  const sourceFolder = path.join(runDir, `large-directory-source-copy-${token}`);
  const sourceCopy = path.join(sourceFolder, filename);
  const backgroundCount = 5005;
  const firstId = `large-directory-${token}-00001`;
  const firstTitle = `目录验收背景·${token}·00001`;
  const firstBody = `非敏感目录背景样例 ${token} 第 1 章。`;
  const env = { ...process.env, TASK_DOCK_DATA_DIR: dataDir, TASKDOCK_DB_PATH: database };
  delete env.TASKDOCK_AGENT_TOKEN;
  delete env.TASKDOCK_CLI_READONLY;
  let volume, target, continued, savedPosition, version, delivery;

  function cli(args) {
    const result = spawnSync(path.resolve(cliPath), ["--json", "novel", ...args, "--project-id", project.id],
      { env, encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `独立 CLI 操作失败，退出码 ${result.status}`);
    const response = JSON.parse(result.stdout.trim());
    assert(!response.error, "独立 CLI 回读返回业务错误");
    return response.data ?? response;
  }
  async function openDirectory() {
    await openManuscript();
    const expand = button(page(), "展开卷章目录");
    await visible(search().or(expand).first());
    if (await expand.isVisible()) await expand.click();
    await visible(search());
  }
  async function choose(scope, label, text) {
    await scope.getByRole("combobox", { name: label, exact: true }).click();
    const option = page().getByRole("listbox", { name: label, exact: true })
      .getByRole("option", { name: text, exact: typeof text === "string" });
    await visible(option);
    await option.click();
  }
  const editor = () => page().getByRole("textbox", { name: `${sourceTitle}正文`, exact: true });
  const body = () => sql("SELECT content FROM novel_chapters WHERE project_id=? AND id=?", target.id)[0]?.content;
  const position = () => editor().evaluate(node => ({ start: node.selectionStart, end: node.selectionEnd,
    top: node.scrollTop, focused: document.activeElement === node }));
  const countDom = async () => {
    const count = await page().locator("[data-chapter-drag-id]").count();
    assert(count > 0 && count <= 100, "正文目录最多挂载 100 个章行，不能将 5000 章铺入 DOM");
    return count;
  };

  await driver.step("桌面创建独立验收卷，事务夹具仅准备 5005 个非敏感背景章", async () => {
    await openDirectory();
    await search().fill("");
    const input = page().getByRole("textbox", { name: "新建卷标题", exact: true });
    await input.fill(volumeTitle);
    await input.press("Enter");
    volume = await until(() => sql("SELECT id,title FROM novel_volumes WHERE project_id=? AND title=?", volumeTitle)[0], "新卷已真实保存");
    const db = new DatabaseSync(database);
    try {
      db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
      assert.equal(db.prepare("SELECT kind FROM workspace_projects WHERE id=?").get(project.id)?.kind, "novel");
      const base = Number(db.prepare("SELECT COALESCE(MAX(sort_order),0) AS n FROM novel_active_chapters WHERE project_id=?").get(project.id).n) + 1000;
      const insert = db.prepare(`INSERT INTO novel_chapters
        (id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at,content_sha256)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
      const now = new Date().toISOString();
      for (let index = 1; index <= backgroundCount; index += 1) {
        const serial = String(index).padStart(5, "0");
        const text = `非敏感目录背景样例 ${token} 第 ${index} 章。`;
        insert.run(`large-directory-${token}-${serial}`, project.id, volume.id,
          `目录验收背景·${token}·${serial}`, text, [...text].filter(c => !/\s/u.test(c)).length, base + index, now, now, sha256(text));
      }
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* 事务尚未开始或已经回滚。 */ }
      throw error;
    } finally { db.close(); }
    mkdirSync(sourceFolder);
    writeFileSync(sourceOriginal, sourceBody, { flag: "wx" });
    copyFileSync(sourceOriginal, sourceCopy);
    assert.equal(sha256(readFileSync(sourceCopy)), sha256(sourceBody));
    await button(nav(), "概览").click();
    await openDirectory();
    await until(async () => (await page().locator(".manuscript-tree-head-copy").textContent()).includes(`${oldActiveCount + backgroundCount} 章`),
      "全量目录章数已加载", 90000);
    await search().fill(volumeTitle);
    return { fixtureOnly: true, backgroundChapters: backgroundCount, originalChapters: oldChapters.length,
      volumeId: volume.id, renderedRows: await countDom() };
  });

  await driver.step("真实目录选择器扫描独立来源副本，按文件名导入第 5001 章以后的末章", async () => {
    await button(page(), "外部资料").click();
    const sources = dialog("外部资料");
    await visible(sources);
    const picker = await driver.pickDirectory(sources, sourceFolder);
    const normalize = value => path.normalize(value).replace(/^\\\\\?\\/, "").toLowerCase();
    const root = await until(() => sql("SELECT id,folder_path AS folder FROM novel_source_root_settings WHERE project_id=?")
      .find(row => normalize(row.folder) === normalize(sourceFolder)), "原生选择的目录已登记");
    await until(async () => await sources.getByRole("combobox", { name: "选择来源目录", exact: true }).inputValue() === root.id,
      "真实资料窗口选中独立副本");
    await button(sources, "扫描").click();
    const scan = await until(() => sql(`SELECT status,files_seen AS filesSeen FROM novel_source_scan_runs
      WHERE project_id=? AND root_id=? ORDER BY rowid DESC LIMIT 1`, root.id)
      .find(row => ["succeeded", "failed", "partial", "cancelled"].includes(row.status)), "目录扫描完成", 60000);
    assert.equal(scan.status, "succeeded");
    assert.equal(scan.filesSeen, 1);
    await choose(sources, "建章方式", /^按文件名建章/);
    await choose(sources, "目标卷", volumeTitle);
    const files = sources.getByRole("region", { name: "来源文件", exact: true });
    await files.getByRole("checkbox", { name: `选择 ${filename}`, exact: true }).check();
    await button(sources, "预览导入（1）").click();
    const preview = dialog("导入预览");
    const summary = preview.getByRole("list", { name: "导入计划统计", exact: true });
    await visible(summary);
    assert.equal(Number(await summary.getByRole("listitem").filter({ hasText: "新建" }).locator("strong").textContent()), 1);
    assert(!sql("SELECT id FROM novel_chapters WHERE project_id=? AND title=?", sourceTitle).length, "预览不得提前创建末章");
    await button(preview, "开始导入（1）").click();
    await preview.waitFor({ state: "hidden", timeout: 70000 });
    target = await until(() => sql(`SELECT c.id,c.title,c.sort_order AS sortOrder,c.content,c.content_sha256 AS hash
      FROM novel_chapters c JOIN novel_chapter_source_provenance p ON p.chapter_id=c.id AND p.project_id=c.project_id
      WHERE c.project_id=? AND c.title=? AND p.relative_path=?`, sourceTitle, filename)[0], "真实末章正文和来源溯源已保存");
    assert.equal(target.content, sourceBody);
    assert.equal(target.hash, sha256(sourceBody));
    const ordered = sql("SELECT id FROM novel_active_chapters WHERE project_id=? ORDER BY sort_order,created_at,id");
    const index = ordered.findIndex(row => row.id === target.id);
    const firstIndex = ordered.findIndex(row => row.id === firstId);
    assert(index >= 5000, "真实来源导入章必须位于后续页，不能用前 5000 条冒充全目录");
    assert(firstIndex >= 0 && firstIndex < 1000, "另一选章必须处于传输首批，覆盖首批与后续页的反序选择");
    await button(sources.locator("footer"), "关闭").click();
    return { picker, rootId: root.id, importedChapterId: target.id, globalOrdinal: index + 1,
      firstBatchChapterId: firstId, firstBatchOrdinal: firstIndex + 1, sourceSha256: target.hash };
  });

  await driver.step("完整大目录按章号搜索末章，最后一页及筛选均保持受控 DOM", async () => {
    await until(async () => (await page().locator(".manuscript-tree-head-copy").textContent()).includes(`${oldActiveCount + backgroundCount + 1} 章`),
      "导入后全量目录包含新末章", 90000);
    await search().fill(volumeTitle);
    const volumeRows = await countDom();
    await until(() => button(page(), "目录最后一页").isEnabled(), "大目录最后一页可操作");
    await button(page(), "目录最后一页").click();
    await visible(chapterTitle(target.id));
    const lastPageRows = await countDom();
    await search().fill("第9999章");
    await visible(chapterTitle(target.id));
    assert.equal(await page().locator("[data-chapter-drag-id]").count(), 1);
    await chapterTitle(target.id).click();
    await visible(editor());
    await until(async () => !await editor().isDisabled() && await editor().inputValue() === sourceBody, "真实末章正文读取完成");
    await search().fill("");
    await visible(chapterTitle(target.id));
    const pagination = page().getByRole("navigation", { name: "卷章目录分页", exact: true });
    await until(() => button(pagination, "目录最后一页").isDisabled(), "清空搜索后目录与正在写的末章同页");
    return { targetId: target.id, volumeRows, lastPageRows, finalRows: await countDom(),
      unfilteredPage: await pagination.locator(".manuscript-count").innerText(), contentSha256: sha256(await editor().inputValue()) };
  }, () => page().locator('aside[aria-label="卷章目录"]'));

  await driver.step("从真实末章续写，正常退出并重开同一章、选区及滚动位置", async () => {
    const addition = `\n【大目录真实续写·${token}】`;
    continued = sourceBody + addition;
    await editor().press("Control+End");
    await page().keyboard.insertText(addition);
    await until(() => body() === continued, "续写已按末章 ID 保存");
    assert.equal(cli(["chapter", "content", "--chapter-id", target.id]).content, continued);
    await editor().press("ArrowUp");
    await editor().press("Home");
    await editor().press("Shift+ArrowRight");
    await editor().press("Shift+ArrowRight");
    savedPosition = await position();
    assert(savedPosition.focused && savedPosition.start > 0 && savedPosition.end > savedPosition.start && savedPosition.top > 0);
    const restart = await driver.restart();
    await openManuscript();
    await visible(editor());
    const restored = await until(async () => {
      const actual = await position();
      return actual.focused && actual.start === savedPosition.start && actual.end === savedPosition.end
        && Math.abs(actual.top - savedPosition.top) <= 3 && actual;
    }, "大目录重开恢复相同末章的焦点、选区和滚动", 60000);
    assert.equal(await editor().inputValue(), continued);
    return { ...restart, chapterId: target.id, sha256: sha256(continued), before: savedPosition, restored };
  });

  await driver.step("桌面创建末章版本，回读完整正文并保留真实版本号", async () => {
    await button(page(), "版本与差异").click();
    const selectedRow = page().locator(".novel-rev-chapter-row[aria-current='true']");
    await visible(selectedRow);
    await until(async () => await selectedRow.getAttribute("aria-label") === sourceTitle, "修订目录直接定位后续页的末章");
    const revisionRows = await page().locator(".novel-rev-chapter-row").count();
    assert(revisionRows > 0 && revisionRows <= 100, "修订目录仅挂载当前页的章节按钮");
    await button(page(), "创建首个快照").click();
    await page().getByRole("textbox", { name: /^快照备注/ }).fill(`5000章后真实末章版本 ${token}`);
    await button(page(), "创建快照").click();
    version = await until(() => sql(`SELECT id,revision_no AS revisionNo,content,content_sha256 AS hash
      FROM novel_manuscript_revisions WHERE project_id=? AND chapter_id=? ORDER BY revision_no DESC`, target.id)[0], "末章快照已创建");
    assert.equal(version.content, continued);
    assert.equal(version.hash, sha256(continued));
    await visible(button(page(), `第 ${version.revisionNo} 版快照`));
    assert.equal((await rpc("novel_manuscript_revision_get", { revisionId: version.id })).content, continued);
    return { chapterId: target.id, revisionRows, revisionId: version.id, revisionNo: version.revisionNo, sha256: version.hash };
  });

  await driver.step("反序选择首批背景章和后续页末章，按书内顺序导出且回读 TXT 与版本", async () => {
    await button(nav(), "出版与交付").click();
    const skip = button(page(), "跳过引导");
    if (await skip.isVisible()) await skip.click();
    const panel = page().getByTestId("novel-text-export");
    await visible(panel);
    await until(() => button(panel, "选择章节导出").isEnabled(), "选章导出入口可用");
    await button(panel, "选择章节导出").click();
    const selector = dialog("选择章节导出");
    const filter = selector.getByRole("searchbox", { name: "搜索卷名或章节名", exact: true });
    await visible(filter);
    const rendered = await selector.locator("[data-export-chapter-id]").count();
    assert(rendered > 0 && rendered <= 100, "交付目录不能挂载全书 5000 个勾选行");
    for (const row of [{ id: target.id, title: sourceTitle }, { id: firstId, title: firstTitle }]) {
      await filter.fill(row.title);
      const item = selector.locator(`[data-export-chapter-id=${JSON.stringify(row.id)}]`);
      await visible(item);
      await item.locator("label").click();
      assert(await item.getByRole("checkbox").isChecked());
    }
    await button(selector, "查看待交付清单").click();
    const expectedIds = [firstId, target.id];
    assert.deepEqual(await selector.locator("[data-export-chapter-id]").evaluateAll(rows => rows.map(row => row.dataset.exportChapterId)), expectedIds);
    await button(selector, "导出所选章节 TXT").click();
    await selector.waitFor({ state: "hidden", timeout: 60000 });
    const row = await until(() => exports().find(item => !oldExports.some(old => old.id === item.id)), "第三份选章交付已保存");
    delivery = cli(["export", "get", "--export-id", row.id]);
    assert.equal(delivery.record.scopeKind, "selection");
    assert.equal(delivery.record.chapterCount, 2);
    assert.deepEqual(delivery.chapters.map(item => item.chapterId), expectedIds);
    assert.equal(delivery.chapters[1].revisionId, version.id, "导出复用桌面创建的相同正文快照");
    assert(inside(dataDir, realpathSync(delivery.record.filePath)), "新交付只读取隔离目录");
    const expectedText = [project.name, volumeTitle, firstTitle, firstBody, sourceTitle, continued, ""].join("\n\n");
    const bytes = readFileSync(delivery.record.filePath);
    assert.equal(sha256(bytes), sha256(expectedText));
    assert.equal(bytes.length, Buffer.byteLength(expectedText));
    assert.equal(delivery.record.contentSha256, sha256(bytes));
    for (const [index, item] of delivery.chapters.entries()) {
      const saved = await rpc("novel_manuscript_revision_get", { revisionId: item.revisionId });
      assert.equal(saved.content, index ? continued : firstBody);
      assert.equal(item.contentSha256, sha256(saved.content));
    }
    const detail = panel.getByRole("region", { name: "导出详情", exact: true });
    await visible(detail);
    assert.deepEqual(await detail.locator("[data-export-manifest-chapter-id]").evaluateAll(rows => rows.map(item => item.dataset.exportManifestChapterId)), expectedIds);
    return { exportId: row.id, renderedRows: rendered, chapterIds: expectedIds, fileSha256: sha256(bytes), revisionId: version.id };
  });

  await driver.step("既有 116 章、历史版本和两份交付保持原样，来源副本未被续写覆盖", async () => {
    const current = new Map(allChapters().map(row => [row.id, row]));
    for (const original of oldChapters) assert.equal(sha256(JSON.stringify(current.get(original.id))), sha256(JSON.stringify(original)),
      `既有章节保持原样：${original.id}`);
    const oldIds = new Set(oldExports.map(row => row.id));
    assert.deepEqual(exports().filter(row => oldIds.has(row.id)), oldExports);
    assert.deepEqual(manifests().filter(row => oldIds.has(row.export_id)), oldManifests);
    const versions = new Map(sql("SELECT * FROM novel_manuscript_revisions WHERE project_id=? ORDER BY id").map(row => [row.id, row]));
    for (const original of oldVersions) assert.equal(sha256(JSON.stringify(versions.get(original.id))), sha256(JSON.stringify(original)),
      `既有历史版本保持原样：${original.id}`);
    for (const file of oldFiles) assert.equal(sha256(readFileSync(file.file)), file.sha256);
    assert.equal(sha256(readFileSync(sourceOriginal)), sha256(sourceBody));
    assert.equal(sha256(readFileSync(sourceCopy)), sha256(sourceBody));
    assert.equal(exports().length, oldExports.length + 1);
    return { originalChaptersPreserved: oldChapters.length, originalVersionsPreserved: oldVersions.length,
      originalExportsPreserved: oldExports.map(row => row.id), newExportId: delivery.record.id,
      backgroundFixtureOnly: backgroundCount, finalChapterCount: current.size };
  });

  await driver.step("独立 CLI 改名后桌面拒绝旧目录页，重新读取后找到相同章节 ID", async () => {
    const limit = 1000;
    const firstPage = () => rpc("novel_chapter_list", { limit, offset: 0, directorySnapshot: true });
    const initial = await firstPage();
    const offset = limit * initial.pageTokens.length;
    const lastPage = expectedPageToken => rpc("novel_chapter_list", { limit, offset, expectedPageToken });
    const firstToken = initial.pageTokens.at(-1);
    const { chapters } = await lastPage(firstToken);
    const sample = chapters.find(row => row.id.startsWith(`large-directory-${token}-`));
    assert(sample, "末批应有可用于并发验收的背景章");
    const rename = title => {
      const current = cli(["chapter", "get", "--chapter-id", sample.id]);
      cli(["chapter", "save", "--payload", JSON.stringify({ id: sample.id, title, expectedRevision: current.revision })]);
    };
    const changedTitle = `${sample.title}（目录核对）`;
    rename(changedTitle);
    try {
      // 在 WebView2 内保留 Tauri 的结构化错误；跨过自动化边界再捕获只会得到通用的 JS 异常。
      const rejected = await page().evaluate(async args => {
        try {
          await window.__TAURI_INTERNALS__.invoke("novel_chapter_list", args);
          return null;
        } catch (cause) {
          return { code: cause?.code, message: cause?.message ?? String(cause) };
        }
      }, { projectId: project.id, limit, offset, expectedPageToken: firstToken });
      assert.equal(rejected?.code, "CONFLICT", "并发改名必须由目录版本检查拒绝");
      assert.match(rejected.message, /directory_snapshot_stale/);
      const fresh = await firstPage();
      const lastToken = fresh.pageTokens.at(-1);
      assert.notEqual(lastToken, firstToken);
      const current = (await lastPage(lastToken)).chapters.find(row => row.id === sample.id);
      assert.equal(current.title, changedTitle);
      return { oldPageRejected: true, errorCode: rejected.code, refreshedSameChapter: current.id, pageOffset: offset };
    } finally {
      rename(sample.title);
    }
  });
}
