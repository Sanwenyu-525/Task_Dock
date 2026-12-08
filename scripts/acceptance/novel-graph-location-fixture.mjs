import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const worldviewKinds = new Set(["location", "faction", "event", "item", "ability", "custom"]);

/** 仅向 driver 已登记的隔离小说项目，通过真实 IPC 写入图谱精准定位样例。 */
export async function seedGraphLocation(driver, project) {
  const guard = () => {
    assert(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "图谱样例必须在独立桌面内准备");
    assert(project?.id, "图谱样例必须使用已创建的小说项目");
    assert.equal(driver.evidence.projectId, project.id, "只能写入 driver 已登记的隔离项目");
  };
  guard();
  const rpc = (command, args = {}) => {
    guard();
    return driver.rpc(driver.page, command, { ...args, projectId: project.id });
  };
  const token = randomUUID().slice(0, 8);
  const name = label => `图谱同名${label}·${token}`;
  const description = (label, index) => `${label}${index ? "第二条目标" : "第一条对照"}，凭证 ${token}-${index + 1}。`;
  const target = (kind, row, text, chapterId) => {
    assert(row?.id && row.projectId === project.id, `${kind} 必须返回本项目真实 ID`);
    return { id: row.id, nodeId: `${worldviewKinds.has(kind) ? "worldview" : kind}:${row.id}`,
      kind, label: row.name ?? row.title, description: text, chapterId };
  };
  const first = {}, second = {};
  const pairs = [first, second];

  for (let index = 0; index < pairs.length; index++) {
    const pair = pairs[index];
    const { volume } = await rpc("novel_volume_save", {
      title: `${index ? "第二卷" : "第一卷"} 图谱验收·${token}`, sortOrder: index,
    });
    assert.equal(volume.projectId, project.id);
    const chapterDescription = description("章节", index);
    const { chapter } = await rpc("novel_chapter_save", {
      title: name("章节"), volumeId: volume.id, sortOrder: index,
    });
    const content = [chapterDescription, ...Array.from({ length: 90 }, (_, line) =>
      `第 ${line + 1} 段：${index ? "第二章守夜人" : "第一章摆渡人"}沿着港口记录潮水、船铃与灯塔。此处只属于 ${token}-${index + 1}，供滚动位置和原章返回核对。`),
    `${chapterDescription}正文末尾。`].join("\n\n");
    await rpc("novel_chapter_save_content", { id: chapter.id, content });
    pair.chapter = { ...target("chapter", chapter, chapterDescription, chapter.id),
      volumeId: volume.id, volumeTitle: volume.title, content };

    const characterDescription = description("人物", index);
    const { character } = await rpc("novel_character_save", {
      name: name("人物"), aliases: "", intro: characterDescription, appearance: "",
      background: "", motivation: "", faction: "", status: "active",
      notes: characterDescription, tags: [], sortOrder: index,
    });
    pair.character = target("character", character, characterDescription, chapter.id);

    const locationDescription = description("地点", index);
    const { entry } = await rpc("novel_worldview_save", {
      kind: "location", name: name("地点"), description: locationDescription,
      tags: [], sortOrder: index,
    });
    pair.location = target("location", entry, locationDescription, chapter.id);

    const plotlineDescription = description("剧情线", index);
    const plotline = await rpc("novel_plotline_save", { draft: {
      name: name("剧情线"), kind: "main", coreQuestion: plotlineDescription,
      summary: plotlineDescription, status: "planned", sortOrder: 10 + index,
    } });
    pair.plotline = target("plotline", plotline, plotlineDescription, chapter.id);

    const outlineDescription = description("大纲", index);
    const outline = await rpc("novel_outline_node_save", {
      plotlineIds: [plotline.id], draft: {
        parentId: null, nodeKind: "chapter_ref", title: name("大纲"), summary: outlineDescription,
        status: "planned", targetChapterId: chapter.id, sortOrder: index,
      },
    });
    pair.outline_node = target("outline_node", outline, outlineDescription, chapter.id);

    const eventDescription = description("时间线事件", index);
    const event = await rpc("novel_timeline_event_save", {
      draft: {
        title: name("事件"), summary: eventDescription, timeKind: "unknown",
        startValue: "", endValue: "", timePrecision: "unknown", calendarRef: "",
        relativeAnchorEventId: null, relativeOffset: "", locationId: entry.id, status: "planned",
      },
      links: [
        { entityType: "character", entityId: character.id, role: "参与人物", note: eventDescription },
        { entityType: "plotline", entityId: plotline.id, role: "关联剧情线", note: eventDescription },
        { entityType: "outline_node", entityId: outline.id, role: "关联大纲", note: eventDescription },
      ],
    });
    pair.timeline_event = target("timeline_event", event, eventDescription, chapter.id);

    const sceneDescription = description("场景", index);
    const scene = await rpc("novel_scene_save", {
      draft: {
        chapterId: chapter.id, title: name("场景"), summary: sceneDescription, sortOrder: index,
        sceneGoal: sceneDescription, conflict: "", outcome: "", povCharacterId: character.id,
        locationId: entry.id, storyTimeRef: "", targetWordCount: 0,
        emotionalStart: "", emotionalEnd: "", status: "planned",
      },
      links: [
        { entityType: "timeline_event", entityId: event.id, role: "关联事件", note: sceneDescription },
        { entityType: "outline_node", entityId: outline.id, role: "关联大纲", note: sceneDescription },
      ],
    });
    pair.scene = target("scene", scene, sceneDescription, chapter.id);
    await rpc("novel_event_presentation_save", { draft: {
      eventId: event.id, chapterId: chapter.id, sceneId: scene.id,
      presentationOrder: index, presentationMode: "present", disclosureLevel: "full", note: eventDescription,
    } });
  }

  const settings = [];
  for (const [kind, label] of [["faction", "势力"], ["event", "历史事件"], ["item", "道具"],
    ["ability", "能力"], ["custom", "其他设定"]]) {
    const text = `图谱${label}目标，凭证 ${token}-${kind}，关联第二条同名章节。`;
    const { entry } = await rpc("novel_worldview_save", {
      kind, name: `图谱${label}·${token}`, description: text, tags: [], sortOrder: 10 + settings.length,
    });
    settings.push(target(kind, entry, text, second.chapter.id));
  }

  const references = [];
  const addReference = async (entityType, item, chapterId) => {
    const { reference } = await rpc("novel_entity_ref_add", {
      entityType, entityId: item.id, chapterId, note: item.description,
      appearanceType: entityType === "character" ? "on_stage" : null,
    });
    assert.equal(reference.chapterId, chapterId);
    references.push(reference);
  };
  for (const pair of pairs) {
    for (const { chapter } of pairs) {
      await addReference("character", pair.character, chapter.id);
      await addReference("worldview", pair.location, chapter.id);
    }
  }
  for (const item of settings) {
    await addReference("worldview", item, second.chapter.id);
  }

  const story = await rpc("novel_story_planning_snapshot");
  const timeline = await rpc("novel_timeline_snapshot");
  const scenePlan = await rpc("novel_scene_planning_snapshot");
  for (const pair of pairs) {
    for (const [kind, rows] of [["outline_node", story.nodes], ["plotline", story.plotlines],
      ["timeline_event", timeline.events], ["scene", scenePlan.scenes]]) {
      assert(rows.some(row => row.id === pair[kind].id && row.projectId === project.id), `${kind} 必须真实持久化`);
    }
    const { chapter } = await rpc("novel_chapter_get", { id: pair.chapter.id });
    assert.equal(chapter.projectId, project.id);
    assert.equal(chapter.volumeId, pair.chapter.volumeId);
    assert.equal(chapter.content, pair.chapter.content);
  }
  const persisted = await rpc("novel_entity_ref_list");
  for (const reference of references) {
    const chapter = pairs.find(pair => pair.chapter.id === reference.chapterId).chapter;
    assert(persisted.refs.some(row => row.id === reference.id && row.chapterId === reference.chapterId
      && row.entityId === reference.entityId && row.projectId === project.id && row.chapterExists
      && row.volumeId === chapter.volumeId && row.volumeTitle === chapter.volumeTitle),
    "出场引用必须保留真实对象和章节身份");
  }
  return { projectId: project.id, first, second, settings, references };
}
