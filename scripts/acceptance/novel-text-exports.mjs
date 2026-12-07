import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export async function verifyNovelTextExports({ project, name, workspace, button, visible, until, cli, check, runDir, desktopOnly }) {
  const scope = ["--project-id", project.id];
  const save = (kind, fields) => cli("novel", kind, "save", ...scope, "--payload", JSON.stringify(fields));
  const versions = id => cli("novel", "revision", "list", ...scope, "--chapter-id", id);
  const update = (id, content) => cli("novel", "chapter", "update-content", ...scope, "--chapter-id", id,
    "--content", content, "--expected-revision", String(versions(id).chapter.revision));
  const list = () => cli("novel", "export", "list", ...scope);
  const get = id => cli("novel", "export", "get", ...scope, "--export-id", id);

  const last = save("volume", { title: "第二卷 返航", sortOrder: 20 });
  const first = save("volume", { title: "第一卷 离岸", sortOrder: 10 });
  save("volume", { title: "待写卷", sortOrder: 0 });
  const end = save("chapter", { title: "尾声", sortOrder: 0 });
  const empty = save("chapter", { title: "留白", volumeId: last.id, sortOrder: 0 });
  const b = save("chapter", { title: "同名来信", volumeId: first.id, sortOrder: 20 });
  const a = save("chapter", { title: "同名来信", volumeId: first.id, sortOrder: 10 });
  const original = "  启航。🌊\r\n\r\n潮水退了。  ";
  const later = "  复核后的启航。🌊\n\n下一班渡轮。";
  const second = "灯塔亮了。\n第二行";
  const ending = "未分卷的最后一封信。";
  update(a.id, original);
  update(b.id, second);
  update(end.id, ending);
  const fixed = [a, b, empty, end];

  function verifyFile(detail, opening) {
    const { record, chapters } = detail;
    const expected = [name, first.title, a.title, opening, b.title, second, last.title, empty.title, "", end.title, ending, ""].join("\n\n");
    const bytes = readFileSync(record.filePath);
    assert.deepEqual(bytes, Buffer.from(expected, "utf8"), "磁盘文件与排定的卷章及原始正文应逐字节一致");
    assert.equal(record.contentSha256, hash(bytes));
    assert.equal(record.byteCount, bytes.length);
    assert.equal(record.chapterCount, fixed.length);
    assert.equal(record.fileExists, true);
    assert.deepEqual(chapters.map(c => c.chapterId), fixed.map(c => c.id));
    assert.deepEqual(chapters.map(c => c.volumeId), [first.id, first.id, last.id, null]);
    const chapterBodies = [opening, second, "", ending];
    for (const [i, c] of chapters.entries()) {
      assert.equal(c.chapterTitle, fixed[i].title);
      assert.equal(c.position, i);
      assert.equal(c.contentSha256, hash(chapterBodies[i]));
      const snapshot = cli("novel", "revision", "get", ...scope, "--revision-id", c.revisionId);
      assert.equal(snapshot.content, chapterBodies[i]);
      assert(versions(c.chapterId).revisions.some(r => r.id === c.revisionId && r.revisionNo === c.revisionNo));
    }
    return { id: record.id, filePath: record.filePath, sha256: hash(bytes), bytes: bytes.length,
      chapters: chapters.map(c => ({ title: c.chapterTitle, id: c.chapterId, version: c.revisionNo, revisionId: c.revisionId })) };
  }

  await button("出版与交付", workspace.getByRole("navigation", { name: "工作空间模块", exact: true })).click();
  const panel = workspace.getByTestId("novel-text-export");
  const details = panel.getByRole("region", { name: "导出详情" });
  const desktopList = () => workspace.evaluate(projectId =>
    window.__TAURI_INTERNALS__.invoke("novel_export_list", { projectId }), project.id);
  const desktopGet = id => workspace.evaluate(args =>
    window.__TAURI_INTERNALS__.invoke("novel_export_get", args), { projectId: project.id, exportId: id });
  let desktop;
  await check("从出版页导出，全书文件重开后逐字节一致，每章版本可经 CLI 回读", async () => {
    await button("导出全书 TXT", panel).click();
    await visible(details.getByRole("heading", { name: "本次交付的实际章节与版本" }));
    const items = await desktopList();
    assert.equal(items.total, 1);
    desktop = await desktopGet(items.items[0].id);
    if (!desktopOnly) assert.deepEqual(get(desktop.record.id), desktop);
    const history = await details.getByRole("listitem").allTextContents();
    assert.equal(history.length, fixed.length);
    desktop.chapters.forEach((c, i) => assert(history[i].includes(c.chapterTitle) && history[i].endsWith(`v${c.revisionNo}`)));
    await button("打开 TXT 文件", details).click();
    await visible(panel.getByText(`已请求系统打开 ${desktop.record.fileName}`, { exact: true }));
    return verifyFile(desktop, original);
  });
  const nextStep = desktopOnly ? "桌面再次导出，改写章使用新版，其余章复用旧版，两份文件可独立重开"
    : "修改正文后从 CLI 导出，桌面可查新章版本，重放请求并保留首稿";
  await check(nextStep, async () => {
    update(a.id, later);
    let next;
    if (desktopOnly) {
      await button("导出全书 TXT", panel).click();
      const items = await until(async () => {
        const result = await desktopList();
        return result.total === 2 && result;
      }, "桌面二次导出完成");
      next = await desktopGet(items.items[0].id);
    } else {
      const create = () => cli("novel", "export", "create", ...scope, "--payload", '{"confirm":true}', "--request-id", "delivery-round-two");
      next = create();
      assert.equal(create().record.id, next.record.id);
      assert.equal(list().total, 2);
    }
    assert.notEqual(next.record.id, desktop.record.id);
    assert.notEqual(next.record.filePath, desktop.record.filePath);
    assert(next.chapters[0].revisionNo > desktop.chapters[0].revisionNo);
    assert.deepEqual(next.chapters.slice(1).map(c => c.revisionId), desktop.chapters.slice(1).map(c => c.revisionId));
    const files = panel.getByRole("list", { name: "已导出的文件" });
    await until(async () => (await files.getByRole("button").count()) === 2, "桌面显示两次导出记录");
    await files.getByRole("button").first().click();
    await visible(details.getByText(next.record.filePath, { exact: true }));
    assert((await details.getByRole("listitem").first().textContent()).endsWith(`v${next.chapters[0].revisionNo}`));
    const result = verifyFile(next, later);
    await files.getByRole("button").nth(1).click();
    await visible(details.getByText(desktop.record.filePath, { exact: true }));
    assert((await details.getByRole("listitem").first().textContent()).endsWith(`v${desktop.chapters[0].revisionNo}`));
    verifyFile(desktopOnly ? await desktopGet(desktop.record.id) : get(desktop.record.id), original);
    await details.screenshot({ path: path.join(runDir, "export-history.png") });
    return result;
  });
}
