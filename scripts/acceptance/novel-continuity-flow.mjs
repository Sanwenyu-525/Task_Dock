import assert from "node:assert/strict";
import path from "node:path";

const book = "钟楼线索复核验收";
const untouchedTitle = "第一章 黄铜钟";
const targetTitle = "第二章 齿轮声";
const untouchedBody = "钟面停在六点。";
const original = "他听见楼上有动静，走到门边。";
const revised = "他听见失踪的钟摆敲了三下，走到门边。";
const ruleId = "thread.expected_position_reached";
const ruleTitle = "预期回收位置已有正文";
const acceptedReason = "核对原稿，第二章缺少钟摆回应。";
const fixedReason = "补写钟摆三声，已在第二章核对回应。";

function invoke(page, command, args) {
  return page.evaluate(([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args]);
}

export async function seedContinuityFlow(main) {
  const { project } = await invoke(main, "workspace_project_save", { name: book, kind: "novel" });
  const projectId = project.id;
  const make = async (title, content) => {
    const { chapter } = await invoke(main, "novel_chapter_save", { projectId, title });
    await invoke(main, "novel_chapter_save_content", { id: chapter.id, content });
    return chapter.id;
  };
  const firstId = await make(untouchedTitle, untouchedBody);
  const chapterId = await make(targetTitle, original);
  const thread = await invoke(main, "novel_story_thread_save", {
    projectId, draft: { threadKind: "foreshadow", title: "失踪的钟摆" },
  });
  await invoke(main, "novel_story_thread_links_set", {
    projectId, threadId: thread.id, expectedRevision: thread.revision,
    links: [
      { role: "setup", targetType: "chapter", targetId: firstId },
      { role: "expected_payoff", targetType: "chapter", targetId: chapterId },
    ],
  });
  return { projectId, firstId, chapterId, threadId: thread.id };
}

export async function verifyContinuityFlow({ workspace, check, until, visible, readDb, runDir, restartWorkspace, projectId, firstId, chapterId, threadId,
  withObservations = false, cli }) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const detail = () => workspace.getByRole("region", { name: "连续性问题详情", exact: true });
  const filters = () => workspace.getByRole("group", { name: "Finding 筛选", exact: true });
  const body = (id) => readDb("SELECT content FROM novel_chapters WHERE id=?", id).content;
  const finding = () => readDb("SELECT id,title,status,scope_chapter_id,status_reason FROM novel_continuity_findings WHERE project_id=? AND target_id=? AND rule_id=?", projectId, threadId, ruleId);
  const latestRun = () => readDb("SELECT id,scope_kind,scope_id,rule_ids_json,findings_total FROM novel_continuity_runs WHERE project_id=? ORDER BY rowid DESC LIMIT 1", projectId);
  const capture = async (label) => {
    const screenshot = `continuity-flow-${label}.png`;
    await workspace.screenshot({ path: path.join(runDir, screenshot) });
    return screenshot;
  };
  const openContinuity = async () => {
    const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await nav.waitFor({ timeout: 90000 });
    await button("修订与审校", nav).click();
    await button("连续性", workspace.getByRole("navigation", { name: "修订与审校子模块", exact: true })).click();
  };
  const select = async (name, value) => {
    const trigger = workspace.getByRole("combobox", { name, exact: true });
    await trigger.scrollIntoViewIfNeeded();
    await trigger.click({ trial: true });
    await trigger.click();
    await workspace.getByRole("listbox", { name, exact: true }).getByRole("option", { name: value, exact: true }).click();
  };
  const run = async (expectedChapterId) => {
    const previousId = latestRun()?.id;
    await button("运行检查").click();
    const completed = await until(() => {
      const current = latestRun();
      return current && current.id !== previousId ? current : null;
    }, "当前章节的检查已写入运行记录");
    assert.equal(completed.scope_kind, "chapter");
    assert.equal(completed.scope_id, expectedChapterId);
    assert.deepEqual(JSON.parse(completed.rule_ids_json), [ruleId]);
    return completed;
  };
  const editor = () => workspace.getByRole("textbox", { name: targetTitle + "正文", exact: true });
  const title = () => detail().getByRole("heading", { name: savedFinding.title, exact: true });
  const verifyReturned = async () => {
    await visible(title());
    await until(() => title().evaluate((element) => new Promise((resolve) => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        resolve(entry.intersectionRatio >= 0.95 && element === document.activeElement);
      }, { threshold: 0.95 });
      observer.observe(element);
    })), "原连续性问题标题进入视口并得到焦点", 5000);
    assert.equal(finding().id, savedFinding.id);
  };
  let savedFinding;

  await check("单章单规则检查如实报告范围，并在另一章生成可定位的问题", async () => {
    await openContinuity();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    await select("检查范围", "章节");
    await select("检查章节", untouchedTitle);
    const rulePicker = workspace.getByRole("region", { name: "检查规则", exact: true });
    await visible(rulePicker.getByRole("checkbox", { name: ruleTitle, exact: true }));
    for (const rule of await rulePicker.getByRole("checkbox").all()) {
      if (await rule.evaluate((input) => input.labels[0].textContent.trim()) !== ruleTitle) await rule.uncheck();
    }
    const empty = await run(firstId);
    assert.equal(empty.findings_total, 0);
    await visible(workspace.getByText("本次所选规则未检出问题", { exact: true }));
    await visible(workspace.getByText(/第一章 黄铜钟.*本次运行所选 1 条规则/));
    const emptyScreenshot = await capture("single-rule");
    await select("检查章节", targetTitle);
    const found = await run(chapterId);
    assert.equal(found.findings_total, 1);
    savedFinding = await until(finding, "第二章 Finding 已生成");
    assert.equal(savedFinding.scope_chapter_id, chapterId);
    await visible(title());
    return { emptyRun: empty.id, positiveRun: found.id, findingId: savedFinding.id, screenshot: emptyScreenshot };
  });

  await check("从连续性证据打开第二章，查看本章版本后改稿并返回同一问题", async () => {
    const evidence = detail().getByRole("region", { name: "证据", exact: true });
    await button(`打开正文：${targetTitle}`, evidence).click();
    await visible(editor());
    assert.equal(await editor().inputValue(), original);
    await button("版本与差异").click();
    await visible(button("创建首个快照"));
    await button("回正文").click();
    await visible(editor());
    assert.equal(await editor().inputValue(), original);
    await button("返回连续性问题").waitFor({ state: "visible", timeout: 5000 });
    await editor().fill(revised);
    await button("返回连续性问题").click();
    await verifyReturned();
    assert.equal(body(chapterId), revised);
    assert.equal(body(firstId), untouchedBody);
    assert.equal(finding().status, "new");
    return { findingId: savedFinding.id, chapterId, screenshot: await capture("returned") };
  });

  await check("返回后按原章节和规则复检，作者确认并保存修复原因", async () => {
    const rerun = await run(chapterId);
    assert.equal(finding().id, savedFinding.id);
    assert.equal(finding().status, "new");
    const reason = () => detail().getByRole("textbox", { name: /^处理原因/ });
    await reason().fill(acceptedReason);
    await button("接受", detail()).click();
    await until(() => finding()?.status === "accepted", "作者接受结果已保存");
    await reason().fill(fixedReason);
    await button("标记已修复", detail()).click();
    await until(() => finding()?.status === "fixed", "作者修复结果已保存");
    await visible(detail().getByRole("region", { name: "状态历史", exact: true }).getByText(fixedReason));
    assert.equal(finding().status_reason, fixedReason);
    return { runId: rerun.id, findingId: savedFinding.id, screenshot: await capture("fixed") };
  });

  await check("重启后可在已修复列表找回原因、原章和改后的正文", async () => {
    const restart = await restartWorkspace({ graceful: true });
    workspace = restart.workspace;
    const projects = workspace.getByRole("region", { name: "工作空间项目" });
    await projects.getByRole("button", { name: new RegExp(book) }).click({ timeout: 90000 });
    await openContinuity();
    await button("已修复", filters()).click();
    await button(`连续性问题 ${savedFinding.title}`).click();
    await visible(detail().getByRole("region", { name: "状态历史", exact: true }).getByText(fixedReason));
    await button(`打开正文：${targetTitle}`, detail().getByRole("region", { name: "证据", exact: true })).click();
    await visible(editor());
    assert.equal(await editor().inputValue(), revised);
    await button("返回连续性问题").click();
    await verifyReturned();
    return { findingId: savedFinding.id, previousPid: restart.previousPid, pid: restart.pid, screenshot: await capture("reopened") };
  });

  if (withObservations) await check("已修复问题再次检出时保留作者裁决，并能查看旧证据后明确重开", async () => {
    const repeatedRun = await run(chapterId);
    const readObservation = (id) => readDb(`SELECT id, finding_id, run_id, sequence, outcome,
      repeated_after_resolution, snapshot_json FROM novel_continuity_observations
      WHERE project_id=? AND finding_id=? AND run_id=?`, projectId, savedFinding.id, id);
    const latest = readObservation(repeatedRun.id);
    assert.equal(latest.outcome, "matched");
    assert.equal(latest.repeated_after_resolution, 1);
    assert.equal(finding().status, "fixed");
    const historical = JSON.parse(latest.snapshot_json);
    assert.equal(historical.status, "fixed");
    assert(Array.isArray(historical.evidence) && historical.evidence.length > 0);
    await button("再次检出", filters()).click();
    await visible(title());
    const observations = detail().getByRole("region", { name: "复查结果与历史", exact: true });
    await visible(observations.getByRole("status").getByText("再次发现已处理的问题", { exact: true }));
    await observations.getByText("查看历次检查与旧证据", { exact: true }).click();
    await observations.getByText(new RegExp(`^第 ${latest.sequence} 次 · 再次发现已处理的问题`)).click();
    await visible(observations.getByRole("heading", { name: "检查时保留的证据" }));
    const screenshot = await capture("repeated-history");
    if (cli) {
      const read = (...args) => cli("novel", "continuity-finding", ...args, "--project-id", projectId);
      const page = read("observations", "--finding-id", savedFinding.id, "--limit", "1");
      assert.equal(page.items.length, 1);
      assert.equal(page.items[0].id, latest.id);
      const old = read("observations", "--finding-id", savedFinding.id, "--limit", "1", "--offset", "1");
      assert.equal(old.items.length, 1);
      assert(old.items[0].sequence < latest.sequence);
      assert.deepEqual(read("observation", "--observation-id", latest.id), page.items[0]);
    }
    const reason = "本轮结构规则再次提示，作者决定继续核对。";
    await detail().getByRole("textbox", { name: /^处理原因/ }).fill(reason);
    await button("重新打开", detail()).click();
    await until(() => finding()?.status === "new", "作者显式重开同一发现");
    assert.equal(finding().status_reason, reason);
    assert.equal(finding().id, savedFinding.id);
    assert.deepEqual(JSON.parse(readObservation(repeatedRun.id).snapshot_json), historical);
    return { findingId: savedFinding.id, observationId: latest.id, screenshot };
  });
}
