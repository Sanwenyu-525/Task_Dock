/** Native WebView2 / actual IPC acceptance, invoked only by isolated revision flow. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";

const sha = value => createHash("sha256").update(value).digest("hex");

function invoke(page, command, args) {
  return page.evaluate(async ([name, data]) => {
    try { return await window.__TAURI_INTERNALS__.invoke(name, data); }
    catch (error) { throw new Error(error?.message || String(error)); }
  }, [command, args]);
}

export async function verifyMaterialEvidenceFlow({
  workspace, check, visible, until, readDb, runDir, restartWorkspace,
  projectId, chapterId, characterId,
}) {
  // The caller is the established isolated runner; verify its exact fixture
  // and data directory again before doing any UI mutations.
  const root = path.resolve("tmp/acceptance/novel-cli");
  const relative = path.relative(root, path.resolve(runDir));
  assert(/^run-[^\\/]+$/.test(relative), "材料验收必须使用本轮隔离运行目录");
  assert(existsSync(path.join(runDir, "data", "task-dock.db")));
  const project = readDb("SELECT id,name,kind,status FROM workspace_projects WHERE id=?", projectId);
  assert.equal(project.name, "旧灯塔修稿验收");
  assert.equal(project.kind, "novel");
  assert.equal(project.status, "active");
  const chapter = readDb("SELECT id,title,content FROM novel_chapters WHERE id=? AND project_id=?",chapterId,projectId);
  assert(chapter, "隔离 fixture 章节必须存在");
  const character = () => readDb("SELECT * FROM novel_characters WHERE id=? AND project_id=?",characterId,projectId);
  const oldCharacter = character();
  assert(oldCharacter?.name, "使用修订影响共用 fixture 的现有角色");
  const refCount = () => readDb("SELECT count(*) AS n FROM novel_entity_refs WHERE project_id=?",projectId).n;
  const originalRefCount = refCount();
  const originalBody = chapter.content;
  const source = originalBody + "\n" + oldCharacter.name + "记录了这次查验。";
  const changed = source + "\n复查结束后，作者补写了一句。";
  const body = () => readDb("SELECT content FROM novel_chapters WHERE id=? AND project_id=?",chapterId,projectId).content;
  const count = () => readDb("SELECT count(*) AS n FROM novel_material_evidence_reviews WHERE project_id=? AND chapter_id=?",projectId,chapterId).n;
  const rpc = (command,args) => invoke(workspace,command,args);
  const button = (name,scope=workspace) => scope.getByRole("button",{name,exact:true});
  const revisions = () => rpc("novel_manuscript_revision_list",{projectId,chapterId});
  const history = (beforeSeq=null) => rpc("novel_material_review_history",{projectId,chapterId,beforeSeq});
  const candidatePanel = () => workspace.getByRole("article",{name:"资料维护候选",exact:true});
  const historyPanel = () => workspace.getByRole("article",{name:"资料证据审查历史",exact:true});
  const target = () => candidatePanel().getByRole("listitem").filter({has:workspace.getByText(oldCharacter.name,{exact:true})});
  const editor = () => workspace.getByRole("textbox",{name:chapter.title+"正文",exact:true});
  const screenshot = async file => {
    await workspace.screenshot({path:path.join(runDir,file)});
    return file;
  };
  let milestone, candidate, reviewed, dismissed, laterSnapshot;

  async function createSnapshot(type,note) {
    await button("新建快照").click();
    await workspace.getByRole("combobox",{name:"快照类型"}).click();
    await workspace.getByRole("option",{name:type,exact:true}).click();
    await workspace.getByRole("textbox",{name:/^快照备注/}).fill(note);
    await button("创建快照").click();
    return until(async()=>{
      const all=(await revisions()).revisions;
      return all.find(row=>row.note===note) || null;
    },"本章真实快照已经写入");
  }

  await check("实际里程碑与资料候选：核对原文、目标版本，记录作者核查",async()=>{
    assert.equal(count(),0);
    await visible(editor());
    await editor().fill(source);
    await button("版本与差异").click();
    await until(()=>body()===source,"正文保存到隔离数据库");
    milestone=await createSnapshot("里程碑快照","R30 材料证据里程碑");
    assert.equal(milestone.source,"milestone");
    assert.equal(milestone.contentSha256,sha(source));
    await button("第 "+milestone.revisionNo+" 版快照").click();
    await visible(candidatePanel().getByText("原文证据："+oldCharacter.name,{exact:true}));
    const preview=await rpc("novel_material_evidence_preview",{projectId,revisionId:milestone.id});
    assert.equal(preview.projectId,projectId);
    assert.equal(preview.chapterId,chapterId);
    assert.equal(preview.revisionId,milestone.id);
    assert.equal(preview.contentSha256,sha(source));
    assert.equal(preview.providerStatus,"ai_unavailable");
    candidate=preview.candidates.find(row=>row.targetId===characterId);
    assert(candidate && candidate.status==="candidate");
    assert.equal(Buffer.from(source).subarray(candidate.byteStart,candidate.byteEnd).toString("utf8"),candidate.quote);
    await button("标记已核查提及",target()).click();
    await visible(historyPanel().getByText("已核查提及",{exact:true}));
    const result=await history();
    assert.equal(result.reviews.length,1);
    reviewed=result.reviews[0];
    assert.equal(reviewed.candidateId,candidate.id);
    assert.equal(reviewed.targetId,characterId);
    assert.equal(reviewed.targetRevision,candidate.targetRevision);
    assert.equal(reviewed.targetUpdatedAt,candidate.targetUpdatedAt);
    assert.equal(reviewed.contentSha256,sha(source));
    assert.equal(reviewed.quote,candidate.quote);
    assert.equal(reviewed.decision,"reviewed");
    assert.equal(count(),1);
    assert.deepEqual(character(),oldCharacter);
    assert.equal(refCount(),originalRefCount);
    assert.equal(body(),source);
    return { milestoneId:milestone.id,receiptId:reviewed.id,sourceHash:reviewed.contentSha256,
      screenshot:await screenshot("material-evidence-reviewed.png"),realUi:true,realIpc:true };
  });

  await check("真实 IPC 严格重放、跨项目与正文/资料写入隔离",async()=>{
    const input={operationId:reviewed.id,projectId,chapterId,revisionId:milestone.id,
      expectedContentSha256:reviewed.contentSha256,candidateId:candidate.id,
      expectedTargetRevision:candidate.targetRevision,decision:"reviewed",reason:reviewed.reason};
    const replay=await rpc("novel_material_review_record",{input});
    assert.deepEqual(replay,reviewed);
    await assert.rejects(()=>rpc("novel_material_review_record",{input:{...input,reason:"改变已提交请求"}}));
    const {project: other}=await rpc("workspace_project_save",{name:"R30 资料证据跨项目拒绝验收",kind:"novel"});
    const {chapter: otherChapter}=await rpc("novel_chapter_save",{projectId:other.id,title:"其他书章节"});
    await assert.rejects(()=>rpc("novel_material_evidence_preview",{projectId:other.id,revisionId:milestone.id}));
    await assert.rejects(()=>rpc("novel_material_review_record",{input:{...input,projectId:other.id,chapterId:otherChapter.id}}));
    assert.equal((await rpc("novel_material_review_history",{projectId:other.id,chapterId,beforeSeq:null})).reviews.length,0);
    assert.equal((await rpc("novel_material_review_history",{projectId,chapterId:otherChapter.id,beforeSeq:null})).reviews.length,0);
    assert.equal(count(),1);
    assert.deepEqual(character(),oldCharacter);
    assert.equal(refCount(),originalRefCount);
    assert.equal(body(),source);
    return { exactReplay:reviewed.id, projectIsolation:true, unchangedFacts:true };
  });

  await check("正文变化阻止标记核查，忽略证据后删除原快照仍保留历史",async()=>{
    await button("回正文").click();
    await visible(editor());
    await editor().fill(changed);
    await button("版本与差异").click();
    await until(()=>body()===changed,"续写已保存");
    await button("第 "+milestone.revisionNo+" 版快照").click();
    await visible(candidatePanel().getByText("旧版证据",{exact:true}));
    assert(await button("标记已核查提及",target()).isDisabled());
    await button("忽略证据",target()).click();
    await visible(historyPanel().getByText("已忽略证据",{exact:true}));
    const result=await history();
    assert.equal(result.reviews.length,2);
    dismissed=result.reviews[0];
    assert.equal(dismissed.decision,"dismissed");
    assert.equal(dismissed.evidenceStatus,"stale");
    assert.equal(dismissed.contentSha256,sha(source));
    assert.equal(dismissed.candidateId,candidate.id);
    assert.equal(count(),2);
    const staleScreenshot=await screenshot("material-evidence-stale.png");
    laterSnapshot=await createSnapshot("手动快照","R30 材料证据后续版本");
    assert.equal(laterSnapshot.contentSha256,sha(changed));
    await button("删除第 "+milestone.revisionNo+" 版快照").click();
    const dialog=workspace.getByRole("dialog",{name:"删除这个历史快照？",exact:true});
    await visible(dialog);
    await button("删除快照",dialog).click();
    await until(async()=>!(await revisions()).revisions.some(row=>row.id===milestone.id),"已从真实版本历史移除非最新里程碑");
    assert.equal(count(),2);
    const retained=await history();
    assert.equal(retained.reviews[0].id,dismissed.id);
    assert.equal(retained.reviews[1].id,reviewed.id);
    assert.equal(retained.reviews[1].quote,candidate.quote);
    assert.deepEqual(character(),oldCharacter);
    assert.equal(refCount(),originalRefCount);
    assert.equal(body(),changed);
    await button("第 "+laterSnapshot.revisionNo+" 版快照").click();
    await visible(historyPanel().getByText("已忽略证据",{exact:true}));
    assert.equal(await candidatePanel().count(),0,"手动快照不能触发候选");
    return { staleScreenshot, historyRetained:2, screenshot:await screenshot("material-evidence-deleted-source.png") };
  });

  await check("隔离进程正常重启，手动快照仍能读回已删除里程碑证据历史",async()=>{
    const restarted=await restartWorkspace({graceful:true,projectId});
    workspace=restarted.workspace;
    assert.notEqual(restarted.previousPid,restarted.pid);
    assert.equal(restarted.previousExitCode,0);
    const primary=workspace.getByRole("navigation",{name:"工作空间模块"});
    await visible(primary);
    await button("修订与审校",primary).click();
    await button("版本",workspace.getByRole("navigation",{name:"修订与审校子模块"})).click();
    await button(chapter.title).click();
    await button("第 "+laterSnapshot.revisionNo+" 版快照").click();
    await visible(historyPanel().getByText("已忽略证据",{exact:true}));
    await visible(historyPanel().getByText("已核查提及",{exact:true}));
    const persisted=await history();
    assert.equal(persisted.reviews.length,2);
    assert.deepEqual(persisted.reviews,[dismissed,reviewed]);
    assert.equal(count(),2);
    assert.equal(body(),changed);
    assert.deepEqual(character(),oldCharacter);
    assert.equal(refCount(),originalRefCount);
    assert.equal(await candidatePanel().count(),0);
    return {previousPid:restarted.previousPid,pid:restarted.pid,reopenedReceipts:2,
      screenshot:await screenshot("material-evidence-reopened.png")};
  });
}

