import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// 只为本次新建的隔离项目准备空白背景章。两份同名章的正文与全部审校操作都走正式入口。
export function seedReviewDirectory(runDir, projectId, otherId, targetId) {
  assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP);
  const root = realpathSync(path.join(process.cwd(), "tmp/acceptance/novel-cli"));
  const run = realpathSync(runDir);
  assert.equal(path.dirname(run), root);
  assert(path.basename(run).startsWith("run-"));
  const dbPath = path.join(run, "data", "task-dock.db");
  assert.equal(realpathSync(dbPath), dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    const chapters = db.prepare("SELECT id, volume_id FROM novel_chapters WHERE project_id=?").all(projectId);
    assert.equal(chapters.length, 3);
    const volumeId = chapters.find(row => row.id === otherId).volume_id;
    const insert = db.prepare(`INSERT INTO novel_chapters
      (id,project_id,volume_id,title,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`);
    const now = new Date().toISOString();
    for (let i = 1; i <= 5000; i++) {
      insert.run(`review-${projectId}-${i}`, projectId, volumeId, `第${1000 + i}章 审校背景稿`, i + 10, now, now);
    }
    const last = db.prepare("SELECT id FROM novel_active_chapters WHERE project_id=? ORDER BY sort_order DESC,created_at DESC,id DESC LIMIT 1").get(projectId);
    assert.equal(last.id, targetId);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return { activeChapters: 5003, backgroundChapters: 5000 };
}

export async function chooseReviewChapter(page, { east, west, title, large, runDir }, visible) {
  const picker = page.getByRole("combobox", { name: "问题关联章节", exact: true });
  await picker.scrollIntoViewIfNeeded();
  await picker.click({ trial: true });
  await picker.click();
  const list = page.getByRole("listbox");
  await visible(list);
  const mountedAtOpen = await list.getByRole("option").count();
  if (large) {
    assert(mountedAtOpen > 0 && mountedAtOpen <= 100);
    await picker.press("End");
    await visible(list.getByRole("option", { name: `${west} / ${title}`, exact: true }));
  }
  await picker.fill("2");
  const options = list.getByRole("option");
  await visible(list.getByRole("option", { name: `${east} / ${title}`, exact: true }));
  await visible(list.getByRole("option", { name: `${west} / ${title}`, exact: true }));
  assert.equal(await options.count(), 2);
  await picker.press("End");
  await picker.press("Enter");
  assert.equal(await picker.inputValue(), `${west} / ${title}`);
  const views = [];
  if (large) {
    const original = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    for (const [theme, label, width] of [["dark", "深色", 960], ["light", "浅色", 1440]]) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole("button", { name: /明暗主题（当前/ }).click();
      await page.getByRole("menuitemradio", { name: label, exact: true }).click();
      await picker.scrollIntoViewIfNeeded();
      await picker.fill("退潮");
      const target = list.getByRole("option", { name: `${west} / ${title}`, exact: true });
      await visible(target);
      await picker.press("End");
      const view = await target.evaluate(el => {
        const rect = el.getBoundingClientRect(), container = el.closest('[role="listbox"]').getBoundingClientRect();
        const text = el.querySelector(".ui-option-label");
        return { width: innerWidth, theme: document.documentElement.dataset.theme,
          fits: rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1 &&
            rect.top >= container.top - 1 && rect.bottom <= container.bottom + 1,
          fullTitle: text.scrollWidth <= text.clientWidth + 1 && text.scrollHeight <= text.clientHeight + 1,
          keyboardTarget: document.activeElement?.getAttribute("aria-activedescendant") === el.id };
      });
      assert.deepEqual(view, { width, theme, fits: true, fullTitle: true, keyboardTarget: true });
      await page.screenshot({ path: path.join(runDir, `review-duplicate-${theme}.png`) });
      views.push(view);
      await picker.press("Enter");
    }
    await page.setViewportSize(original);
  }
  return { mountedAtOpen, selected: await picker.inputValue(), views };
}

export async function verifyExpiredReviewScope(call, readDb, projectId) {
  const { volume } = await call("novel_volume_save", { title: "即将移除的审校卷" });
  const { chapter } = await call("novel_chapter_save", { title: "未分卷的后记" });
  const round = await call("novel_review_round_save", { draft: {
    name: "核对已移除卷", status: "active", scopeKind: "volume", scopeVolumeId: volume.id,
  } });
  await call("novel_volume_delete", { id: volume.id });
  const draft = { roundId: round.id, chapterId: chapter.id, title: "失去范围的审校问题" };
  await assert.rejects(() => call("novel_review_issue_save", { draft }), /范围已失效/);
  const row = readDb("SELECT scope_kind,scope_volume_id FROM novel_review_rounds WHERE id=? AND project_id=?", round.id, projectId);
  assert.equal(row.scope_kind, "volume");
  assert.equal(row.scope_volume_id, null);
  assert.equal(readDb("SELECT COUNT(*) AS n FROM novel_review_issues WHERE round_id=?", round.id).n, 0);
  return { roundId: round.id, refusedChapter: chapter.id };
}
