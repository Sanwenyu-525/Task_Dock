import assert from "node:assert/strict";
import path from "node:path";
import { reviewCycle } from "./novel-review-cycle.mjs";
import { chooseReviewChapter, seedReviewDirectory, verifyExpiredReviewScope } from "./novel-review-chapter-choice.mjs";

const book = "雾港审校验收";
const firstTitle = "第一章 盐灯";
const chapterTitle = "第二章 退潮";
const firstBody = "第一章的正文保持原样。";
const otherVolumeBody = "东港一卷同名章保留原稿。";
const west = "第二卷 西港";
const east = "第一卷 东港";
const original = "水退到石阶下面。\n晚班渡船在今日清晨离港。";
const revised = "水退到石阶下面。\n早班渡船在今日清晨离港。";
const roundTitle = "核对港口时间线";
const issueTitle = "渡船班次与离港时间不一致";
const evidence = "第二段写的是「晚班渡船在今日清晨离港」。";
const action = "核对时刻，把晚班改为早班。";
const acceptReason = "按设定表核实，这趟渡船是早班。";
const fixReason = "把班次改为早班，已和停靠时间核对。";

function invoke(page, command, args) {
  return page.evaluate(async ([name, payload]) => {
    try { return await window.__TAURI_INTERNALS__.invoke(name, payload); }
    catch (error) { throw new Error(error?.detail || error?.message || String(error)); }
  }, [command, args]);
}

export async function seedReviewFlow(main) {
  const { project } = await invoke(main, "workspace_project_save", { name: book, kind: "novel" });
  const makeVolume = async title => (await invoke(main, "novel_volume_save", { projectId: project.id, title })).volume.id;
  const firstVolume = await makeVolume(east);
  const secondVolume = await makeVolume(west);
  const make = async (volumeId, title, content, sortOrder) => {
    const { chapter } = await invoke(main, "novel_chapter_save", { projectId: project.id, volumeId, title, sortOrder });
    await invoke(main, "novel_chapter_save_content", { id: chapter.id, content });
    return chapter.id;
  };
  return { projectId: project.id, firstId: await make(firstVolume, firstTitle, firstBody),
    otherId: await make(firstVolume, chapterTitle, otherVolumeBody), chapterId: await make(secondVolume, chapterTitle, original, 10000) };
}

export async function verifyReviewFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace, projectId, firstId, otherId, chapterId,
  withWorkflow = false }) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const detail = () => workspace.locator(".novel-rv-detail");
  const detailTitle = () => detail().getByRole("heading", { name: issueTitle, exact: true });
  const issueRow = () => button(`审校问题 ${issueTitle}`);
  const body = (id) => readDb("SELECT content FROM novel_chapters WHERE id=?", id).content;
  const issue = () => readDb("SELECT id,round_id,chapter_id,status,evidence,suggested_action FROM novel_review_issues WHERE project_id=? AND title=?", projectId, issueTitle);
  const history = (id, status) => readDb("SELECT from_status,to_status,reason FROM novel_review_issue_history WHERE issue_id=? AND to_status=?", id, status);
  const capture = async (label) => {
    const screenshot = `review-flow-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, screenshot) });
    return screenshot;
  };
  const openReview = async () => {
    const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await nav.waitFor({ state: "visible", timeout: 90000 });
    await button("修订与审校", nav).click();
    const subNav = workspace.getByRole("navigation", { name: "修订与审校子模块", exact: true });
    await button("修订与审校", subNav).click();
  };
  const select = async (name, value) => {
    const trigger = workspace.getByRole("combobox", { name, exact: true });
    // 先滚到表单控件再点击，和手动操作相同。展开后的外部滚动会收起菜单。
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click({ trial: true });
    await trigger.click();
    const list = workspace.getByRole("listbox", { name, exact: true });
    await list.getByRole("option", { name: value, exact: true }).click();
  };
  const setStatus = async (status, reason) => {
    await button("编辑问题", detail()).click();
    await select("问题状态", status);
    await detail().locator("#review-issue-status-reason").fill(reason);
    await button("保存问题", detail()).click();
    await visible(detailTitle());
    await visible(detail().getByText(reason));
  };
  const verifyReturnPosition = async () => {
    const title = detailTitle();
    await visible(title);
    await until(() => title.evaluate((element) => new Promise((resolve) => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        resolve(entry.intersectionRatio >= 0.95 && element === document.activeElement);
      }, { threshold: 0.95 });
      observer.observe(element);
    })), "原问题标题出现在实际视口并取得焦点", 5000);
  };
  let issueId;
  let roundId;
  const cycle = withWorkflow ? reviewCycle({ check, until, visible, readDb, workspace, projectId, chapterId, body: () => body(chapterId) }) : null;

  if (withWorkflow) await check("准备跨卷同名章和五千条背景目录", () => seedReviewDirectory(runDir, projectId, otherId, chapterId));
  await check("在桌面建审校轮次，为第二章记录带证据的问题并确认", async () => {
    await openReview();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await button("新建轮次").click();
    await workspace.getByRole("textbox", { name: "轮次名称", exact: true }).fill(roundTitle);
    await button("创建轮次").click();
    await visible(button(`审校轮次 ${roundTitle}`));
    await button("记录问题", workspace.locator(".novel-rv-issues")).click();
    await detail().getByRole("textbox", { name: "问题标题", exact: true }).fill(issueTitle);
    const selection = await chooseReviewChapter(workspace, { east, west, title: chapterTitle, large: withWorkflow, runDir }, visible);
    await detail().locator("#review-issue-evidence").fill(evidence);
    await detail().locator("#review-issue-action").fill(action);
    await button("记录问题", detail()).click();
    const created = await until(issue, "审校问题已写入数据库");
    issueId = created.id;
    roundId = created.round_id;
    assert.equal(created.chapter_id, chapterId);
    assert.equal(created.status, "open");
    assert.equal(created.evidence, evidence);
    assert.equal(created.suggested_action, action);
    await setStatus("已确认", acceptReason);
    assert.equal(issue().status, "accepted");
    assert.equal(history(issueId, "accepted").reason, acceptReason);
    const layout = await issueRow().evaluate(row => ({
      listHeight: row.closest(".novel-rv-list-body").clientHeight,
      rowHeight: row.getBoundingClientRect().height,
    }));
    assert(layout.rowHeight > 0 && layout.listHeight + 1 >= layout.rowHeight,
      `审校问题列表高度 ${layout.listHeight}px 无法显示完整问题行 ${layout.rowHeight}px`);
    return { issueId, roundId, chapterId, selection, layout, screenshot: await capture("recorded") };
  });

  if (cycle) await cycle.start(issueId);

  await check("从问题打开第二章并查看本章版本，回正文改稿后仍能返回原问题", async () => {
    await button("打开关联正文", detail()).click();
    const editor = workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), original);
    const returnToIssue = button("返回审校问题");
    await visible(returnToIssue);
    const screenshot = await capture("chapter");
    await button("版本与差异").click();
    if (!cycle) {
      await button("创建首个快照").click();
      await workspace.getByRole("textbox", { name: /^快照备注/ }).fill("审校改稿前的版本");
      await button("创建快照").click();
    }
    await visible(button("第 1 版快照"));
    const versionsScreenshot = await capture("versions");
    await button("回正文").click();
    await visible(editor);
    assert.equal(await editor.inputValue(), original);
    await returnToIssue.waitFor({ state: "visible", timeout: 5000 });
    await editor.fill(revised);
    await returnToIssue.click();
    await verifyReturnPosition();
    assert.equal(await issueRow().getAttribute("aria-current"), "true");
    await visible(detail().getByText(evidence, { exact: true }));
    assert.equal(body(chapterId), revised);
    assert.equal(body(firstId), firstBody);
    assert.equal(body(otherId), otherVolumeBody);
    assert.equal(issue().status, cycle ? "in_progress" : "accepted");
    return { issueId, chapterId, screenshot, versionsScreenshot, returnedDetail: await capture("returned") };
  });

  if (cycle) {
    await cycle.compare(issueId, fixReason, original, revised, runDir);
    await verifyReturnPosition();
  } else await check("标为已修复后保留原问题、证据和处理原因", async () => {
    const filters = workspace.getByRole("group", { name: "问题状态筛选" });
    await button("未关闭", filters).click();
    assert.equal(await button("未关闭", filters).getAttribute("aria-pressed"), "true");
    await setStatus("已修复", fixReason);
    assert.equal(await issueRow().getAttribute("aria-current"), "true");
    assert.equal(await button("全部", filters).getAttribute("aria-pressed"), "true");
    await visible(detail().getByText(evidence, { exact: true }));
    await visible(detail().getByText(action, { exact: true }));
    await visible(detail().getByText("已确认 → 已修复", { exact: true }));
    const fixed = issue();
    assert.equal(fixed.id, issueId);
    assert.equal(fixed.status, "fixed");
    assert.equal(history(issueId, "fixed").reason, fixReason);
    assert.equal(body(chapterId), revised);
    return { issueId, status: fixed.status, screenshot: await capture("fixed") };
  });

  await check("重启应用后能找回已修复问题、原证据和改后的正文", async () => {
    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    const projects = workspace.getByRole("region", { name: "工作空间项目" });
    await projects.getByRole("button", { name: new RegExp(book) }).click({ timeout: 90000 });
    await openReview();
    await button(`审校轮次 ${roundTitle}`).click();
    await button("已修复", workspace.getByRole("group", { name: "问题状态筛选" })).click();
    await issueRow().click();
    await visible(detail().getByText(evidence, { exact: true }));
    await visible(detail().getByText(acceptReason));
    await visible(detail().getByText(fixReason).first());
    assert.equal(issue().id, issueId);
    assert.equal(body(firstId), firstBody);
    assert.equal(body(otherId), otherVolumeBody);
    await button("打开关联正文", detail()).click();
    const editor = workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), revised);
    await button("返回审校问题").click();
    await verifyReturnPosition();
    return { issueId, previousPid: restart.previousPid, pid: restart.pid, screenshot: await capture("reopened") };
  });
  if (cycle) await cycle.reopen(workspace, issueId, fixReason, runDir);
  await check("删除空卷后拒绝把未分卷章挂到原审校轮次", async () => {
    const result = await verifyExpiredReviewScope((name, args) => invoke(workspace, name, { projectId, ...args }), readDb, projectId);
    await workspace.reload();
    await openReview();
    await button("审校轮次 核对已移除卷").click();
    await visible(workspace.getByText(/可在「编辑轮次」重新选择范围/));
    assert(await button("记录问题", workspace.locator(".novel-rv-issues")).isDisabled());
    return result;
  });
  await check("归档后按来源和卷章找回原问题，允许读取且锁定写入", async () => {
    const before = issue();
    await invoke(workspace, "workspace_project_set_status", { id: projectId, status: "archived" });
    await workspace.reload();
    await openReview();
    await button(`审校轮次 ${roundTitle}`).click();
    await visible(workspace.getByText(/项目已归档/).first());
    await button("全部", workspace.getByRole("group", { name: "问题状态筛选" })).click();
    await select("按来源筛选", "规则检查");
    await visible(workspace.getByText("当前筛选没有问题"));
    await select("按来源筛选", "人工记录");
    const filter = workspace.getByRole("combobox", { name: "按章节筛选", exact: true });
    await filter.fill(west);
    await workspace.getByRole("option", { name: `${west} / ${chapterTitle}`, exact: true }).click();
    await issueRow().click();
    await visible(detail().getByText(evidence, { exact: true }));
    assert(await button("记录问题", workspace.locator(".novel-rv-issues")).isDisabled());
    assert.deepEqual(issue(), before);
    assert.equal(body(otherId), otherVolumeBody);
    const screenshot = await capture("archived");
    await button("打开关联正文", detail()).click();
    const editor = workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
    await visible(editor);
    assert.equal(await editor.inputValue(), revised);
    assert.equal(await editor.isEditable(), false);
    await button("返回审校问题").click();
    await verifyReturnPosition();
    return { issueId, chapterId, screenshot };
  });
}
