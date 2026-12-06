import assert from "node:assert/strict";
import path from "node:path";

const rules = {
  thread: "thread.resolved_without_actual",
  relation: "timeline.hard_order_violation",
  scene: "scene.event_location_conflict",
  presentation: "presentation.scene_event_not_linked",
};
const threadTitle = "打不开的北闸";
const earlierTitle = "早班接管水闸";
const sceneTitle = "推开侧门";
const otherSceneTitle = "撤空岸边街市";
const waterGate = "北水闸";

export async function seedContinuityObjects(main) {
  const invoke = (command, args) => main.evaluate(
    ([name, payload]) => window.__TAURI_INTERNALS__.invoke(name, payload), [command, args],
  );
  const { project } = await invoke("workspace_project_save", { name: "北闸连续性往返验收", kind: "novel" });
  const projectId = project.id;
  const save = (command, args) => invoke(command, { projectId, ...args });
  const { chapter } = await save("novel_chapter_save", { title: "第一章 闸门外" });
  const { chapter: discarded } = await save("novel_chapter_save", { title: "作废样稿" });
  const thread = await save("novel_story_thread_save", {
    draft: { threadKind: "foreshadow", title: threadTitle, status: "resolved" },
  });
  const [threadLink] = await save("novel_story_thread_links_set", {
    threadId: thread.id, expectedRevision: thread.revision,
    links: [{ role: "actual_payoff", targetType: "chapter", targetId: discarded.id, note: "原回收关联备注" }],
  });
  await invoke("novel_chapter_delete", { id: discarded.id });
  const makePlace = async (name, description = "") => (await save("novel_worldview_save", { kind: "location", name, description, tags: [] })).entry;
  const library = await makePlace("旧书库", "侧门通往地下档案室");
  const otherLibrary = await makePlace("旧书库", "同名地点在城西，不用于本场景");
  const gate = await makePlace(waterGate);
  const makeEvent = (title, startValue) => save("novel_timeline_event_save", {
    draft: {
      title, summary: "", timeKind: "absolute", startValue, endValue: "", timePrecision: "day", calendarRef: "",
      relativeAnchorEventId: null, relativeOffset: "", locationId: gate.id, status: "confirmed",
    },
  });
  const early = await makeEvent(earlierTitle, "2026-02-03");
  const late = await makeEvent("水位开始回落", "2026-02-04");
  const relation = await save("novel_timeline_relation_save", {
    draft: { fromEventId: late.id, toEventId: early.id, relationType: "before", hardConstraint: true, note: "原始先后关系" },
  });
  const makeScene = (title, sortOrder, links) => save("novel_scene_save", {
    draft: {
      chapterId: chapter.id, title, summary: "", sortOrder, sceneGoal: "", conflict: "", outcome: "", povCharacterId: null,
      locationId: library.id, storyTimeRef: "", targetWordCount: 0, emotionalStart: "", emotionalEnd: "", status: "planned",
    },
    links,
  });
  const scene = await makeScene(sceneTitle, 0, [{ entityType: "timeline_event", entityId: late.id, role: "related", note: "" }]);
  const otherScene = await makeScene(otherSceneTitle, 1, []);
  const presentation = await save("novel_event_presentation_save", {
    draft: {
      eventId: late.id, chapterId: chapter.id, sceneId: otherScene.id, presentationOrder: 0,
      presentationMode: "present", disclosureLevel: "full", note: "原始叙事呈现",
    },
  });
  const { revision } = await save("novel_continuity_snapshot", {});
  await save("novel_continuity_run", { scopeKind: "book", ruleIds: Object.values(rules), expectedRevision: revision });
  return { projectId, chapter, thread, threadLink, early, late, relation, scene, otherScene, presentation, gate, library, otherLibrary };
}

export async function verifyContinuityObjects({
  workspace, check, until, visible, readDb, runDir, projectId, thread, threadLink, early, late, relation, scene, presentation, gate, library, otherLibrary,
}) {
  const button = (name, scope = workspace) => scope.getByRole("button", { name, exact: true });
  const detail = workspace.getByRole("region", { name: "连续性问题详情", exact: true });
  const evidence = detail.getByRole("region", { name: "证据", exact: true });
  const target = detail.getByRole("region", { name: "发现目标", exact: true });
  const back = button("返回连续性发现");
  const finding = (ruleId) => readDb(`SELECT id,title,status,scope_chapter_id,scope_scene_id
    FROM novel_continuity_findings WHERE project_id=? AND rule_id=?`, projectId, ruleId);
  const latestRun = () => readDb(`SELECT id,scope_kind,scope_id,rule_ids_json,findings_total,new_count,stale_count FROM novel_continuity_runs
    WHERE project_id=? ORDER BY rowid DESC LIMIT 1`, projectId);
  const capture = async (name) => {
    const file = `continuity-objects-${name}.png`;
    await workspace.screenshot({ path: path.join(runDir, file) });
    return file;
  };
  const open = async (ruleId) => {
    const saved = finding(ruleId);
    assert(saved, `本机规则未生成 ${ruleId}`);
    await button(`连续性问题 ${saved.title}`).click({ timeout: 15000 });
    await visible(detail.getByRole("heading", { name: saved.title, exact: true }));
    return saved;
  };
  const follow = async (scope, type, id) => {
    const link = scope.locator(`button[data-ref-type="${type}"][data-ref-id="${id}"]`);
    await visible(link);
    await link.click();
  };
  const focusedHeading = async (heading, message) => {
    await visible(heading);
    await until(() => heading.evaluate((element) => new Promise((resolve) => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        resolve(entry.intersectionRatio >= 0.95 && element === document.activeElement);
      }, { threshold: 0.95 });
      observer.observe(element);
    })), message, 5000);
  };
  const returnTo = async (saved) => {
    await back.click({ timeout: 15000 });
    await focusedHeading(detail.getByRole("heading", { name: saved.title, exact: true }), "已定位原发现标题");
  };
  const choose = async (label, name) => {
    await workspace.getByRole("combobox", { name: label, exact: true }).click();
    await workspace.getByRole("listbox", { name: label, exact: true }).getByRole("option", { name, exact: true }).click();
  };
  const rerun = async (ruleId, saved) => {
    const previousId = latestRun().id;
    await button("运行检查").click();
    const current = await until(() => {
      const run = latestRun();
      return run?.id !== previousId ? run : null;
    }, "记录原范围复检");
    const scopeId = saved.scope_scene_id ?? saved.scope_chapter_id;
    assert.equal(current.scope_kind, saved.scope_scene_id ? "scene" : scopeId ? "chapter" : "book");
    assert.equal(current.scope_id, scopeId);
    assert.equal(current.findings_total, 4);
    assert.equal(current.new_count, 0);
    assert.equal(current.stale_count, 1);
    assert.deepEqual(JSON.parse(current.rule_ids_json), [ruleId]);
    assert.equal(finding(ruleId).id, saved.id);
    assert.equal(finding(ruleId).status, "stale");
    return current.id;
  };

  await check("线索与失效关联分别打开原记录，保存线索后返回同一发现", async () => {
    const nav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await nav.waitFor({ timeout: 90000 });
    await button("修订与审校", nav).click();
    await button("连续性", workspace.getByRole("navigation", { name: "修订与审校子模块", exact: true })).click();
    const skip = button("跳过引导");
    if (await skip.isVisible()) await skip.click();
    const saved = await open(rules.thread);
    await follow(target, "thread", thread.id);
    const title = workspace.getByRole("textbox", { name: "条目标题", exact: true });
    await visible(title);
    assert.equal(await title.inputValue(), threadTitle);
    const revised = `${threadTitle}（待重新绑定）`;
    await title.fill(revised);
    await button("保存条目").click();
    await until(() => readDb("SELECT title FROM novel_story_threads WHERE id=?", thread.id)?.title === revised, "原线索已保存");
    await returnTo(saved);
    await follow(evidence, "thread_link", threadLink.id);
    const link = workspace.locator(`[data-thread-link-id="${threadLink.id}"]`);
    await visible(link.getByText("关联备注：原回收关联备注", { exact: true }));
    await visible(link.getByText("关联目标已失效，原关联记录仍保留。", { exact: true }));
    const screenshot = await capture("invalid-link");
    await returnTo(saved);
    return { findingId: saved.id, threadId: thread.id, threadLinkId: threadLink.id, screenshot };
  });

  await check("精确打开事件和硬约束关系，修正原方向后复检", async () => {
    const saved = await open(rules.relation);
    await follow(target, "timeline_event", early.id);
    const field = workspace.locator("#timeline-event-title");
    await visible(field);
    assert.equal(await field.inputValue(), earlierTitle);
    await returnTo(saved);
    await follow(evidence, "timeline_relation", relation.id);
    const row = workspace.locator(`[data-timeline-relation-id="${relation.id}"]`);
    await visible(row.getByText("原始先后关系", { exact: true }));
    await button("编辑时间关系", row).click();
    await choose("关系类型", "晚于");
    await workspace.locator("#timeline-relation-note").fill("水位在接管后一天回落");
    await button("保存时间关系").click();
    await until(() => readDb("SELECT relation_type FROM novel_timeline_event_relations WHERE id=?", relation.id)?.relation_type === "after", "原关系方向已保存");
    const relationRow = readDb("SELECT from_event_id,to_event_id,hard_constraint,note FROM novel_timeline_event_relations WHERE id=?", relation.id);
    assert.deepEqual({ ...relationRow }, { from_event_id: late.id, to_event_id: early.id, hard_constraint: 1, note: "水位在接管后一天回落" });
    const screenshot = await capture("relation-saved");
    await returnTo(saved);
    return { findingId: saved.id, relationId: relation.id, screenshot, rerunId: await rerun(rules.relation, saved) };
  });

  await check("世界观证据打开两个同名地点中的原记录，编辑后返回并回读", async () => {
    const saved = await open(rules.scene);
    const libraryEvidence = evidence.getByRole("article", { name: `证据 ${library.name}`, exact: true });
    const located = workspace.locator(`[data-worldview-entry-id="${library.id}"]`);
    const jump = workspace.getByRole("group", { name: "连续性世界观证据", exact: true });
    const place = (id) => readDb("SELECT name,description FROM novel_worldview_entries WHERE id=?", id);
    await follow(libraryEvidence, "worldview", library.id);
    await focusedHeading(jump, "原世界观条目定位反馈进入视口并获得焦点");
    await visible(located.getByText(library.description, { exact: true }));
    await button("编辑", located).click();
    const updatedName = "旧书库（地下档案室）";
    const updatedDescription = "从内院侧门进入地下档案室。";
    await located.getByRole("textbox", { name: "名称", exact: true }).fill(updatedName);
    await located.getByRole("textbox", { name: "描述", exact: true }).fill(updatedDescription);
    await button("保存设定", located).click();
    await until(() => place(library.id)?.description === updatedDescription, "原世界观条目已保存");
    assert.deepEqual({ ...place(library.id) }, { name: updatedName, description: updatedDescription });
    assert.deepEqual({ ...place(otherLibrary.id) }, { name: otherLibrary.name, description: otherLibrary.description });
    await returnTo(saved);
    await visible(libraryEvidence.getByText(library.name, { exact: true }));
    await follow(evidence, "worldview", gate.id);
    await visible(workspace.locator(`[data-worldview-entry-id="${gate.id}"]`));
    await returnTo(saved);
    await follow(libraryEvidence, "worldview", library.id);
    await focusedHeading(jump, "第二次打开仍定位当前世界观条目");
    await visible(located.getByText(updatedDescription, { exact: true }));
    const screenshot = await capture("worldview-saved");
    await returnTo(saved);
    return { findingId: saved.id, entryId: library.id, sameNameEntryId: otherLibrary.id, secondEvidenceId: gate.id, screenshot };
  });

  await check("原场景地点与事件对齐，回到同一发现后复检", async () => {
    const saved = await open(rules.scene);
    await follow(target, "scene", scene.id);
    const region = workspace.getByRole("region", { name: "场景详情", exact: true });
    await visible(region);
    assert.equal(await region.getAttribute("data-scene-id"), scene.id);
    await focusedHeading(region.getByRole("heading", { name: sceneTitle, exact: true }), "原场景标题进入视口并获得焦点");
    assert.equal(await region.getByRole("textbox", { name: "场景标题", exact: true }).inputValue(), sceneTitle);
    await region.getByRole("textbox", { name: "搜索场景地点", exact: true }).fill(waterGate);
    await region.getByRole("radio", { name: `${waterGate}（地点）`, exact: true }).check();
    await button("保存场景").click();
    await until(() => readDb("SELECT location_id FROM novel_scene_plans WHERE id=?", scene.id)?.location_id === gate.id, "原场景地点已保存");
    await returnTo(saved);
    return { findingId: saved.id, sceneId: scene.id, screenshot: await capture("scene-returned"), rerunId: await rerun(rules.scene, saved) };
  });

  await check("原叙事呈现改为章节级，复检后保留原发现和历史证据", async () => {
    const saved = await open(rules.presentation);
    await follow(evidence, "presentation", presentation.id);
    const row = workspace.locator(`[data-timeline-presentation-id="${presentation.id}"]`);
    await visible(row.getByText("原始叙事呈现", { exact: true }));
    await button("编辑事件呈现", row).click();
    await choose("呈现场景", "章节级呈现，不指定场景");
    await workspace.locator("#timeline-presentation-note").fill("先由叙述交代水位，暂不绑定场景");
    await button("保存事件呈现").click();
    await until(() => readDb("SELECT scene_id FROM novel_event_presentations WHERE id=?", presentation.id)?.scene_id === null, "原呈现已改为章节级");
    await returnTo(saved);
    const rerunId = await rerun(rules.presentation, saved);
    await visible(evidence.getByText(otherSceneTitle, { exact: true }).first());
    return { findingId: saved.id, presentationId: presentation.id, rerunId, screenshot: await capture("historical-evidence") };
  });
}
