import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";

const repoDir = process.cwd();
const root = path.join(repoDir, "tmp", "adr0027-closeout-20261204");
const inputExe = process.env.ADR_NATIVE_EXE;
const devUrl = process.env.ADR_VITE_URL || "http://localhost:1420";
const runRequested = process.argv.includes("--run");
const git = (...args) => execFileSync("git", args, {cwd: repoDir, encoding:"utf8"}).trim();
const affected = [
  "src/workbench/WorkbenchShell.tsx", "src/workbench/ProjectManagementPanel.tsx",
  "src/workbench/ProjectPlanContainers.tsx", "src/workbench/ProjectSettingsPanel.tsx",
  "src-tauri/src/project_hub", "src-tauri/src/lib.rs", "src/lib/bridge.ts",
  "src/components/roadmap/PlanningWorkspace.tsx", "src/components/roadmap/PlanningWorkspace.focus.test.tsx",
  "src/workbench/WorkbenchShell.test.tsx", "src/workbench/ProjectManagementPanel.css",
  "src/workspace/workspaceProfiles.ts", "src/workspace/workspaceProfiles.test.ts", "src/workbench/ProjectWorkspacePanel.tsx",
];
const hash = (buffer) => createHash("sha256").update(buffer).digest("hex");
const digest = (file) => new Promise((resolve, reject) => {
  const h = createHash("sha256");
  const stream = fs.createReadStream(file);
  stream.on("data", (chunk) => h.update(chunk));
  stream.once("error", reject);
  stream.once("end", () => resolve(h.digest("hex")));
});
const preflight = async () => {
  const exe = inputExe ? fs.realpathSync(path.resolve(inputExe)) : null;
  if (exe) assert(path.extname(exe).toLowerCase() === ".exe", "Must supply a Windows executable");
  const meta = {
    head: git("rev-parse", "HEAD"),
    scopedStatus: git("status", "--porcelain=v1", "--", ...affected),
    scopedDiffSha256: hash(git("diff", "HEAD", "--", ...affected)),
    newSourceFiles: Object.fromEntries(git("ls-files","--others","--exclude-standard","--",...affected).split(/\r?\n/).filter(Boolean).map(file=>[file,hash(fs.readFileSync(path.join(repoDir,file)))])),
    exe,
    exeSha256: exe && await digest(exe),
    viteUrl: devUrl,
  };
  if (process.env.ADR_NATIVE_SHA256) assert.equal(meta.exeSha256, process.env.ADR_NATIVE_SHA256.toLowerCase(), "Binary SHA does not match fresh build artifact");
  return meta;
};
const identity = await preflight();
if (!runRequested) {
  console.log(JSON.stringify({mode:"preflight-no-app-launched", ...identity}, null, 2));
  process.exit(0);
}
assert(identity.exe && process.env.ADR_NATIVE_SHA256, "Set ADR_NATIVE_EXE and ADR_NATIVE_SHA256 from the fresh Debug build");
assert(fs.existsSync(path.join(repoDir, "src", "workbench", "ProjectPlanContainers.tsx")), "Run from TaskDock repo root");
const ready = await fetch(new URL("/workspace.html", devUrl), { signal: AbortSignal.timeout(5000) });
assert(ready.ok, "The existing main-checkout Vite workspace endpoint is not ready");
const run = path.join(root, "native-" + Date.now());
fs.mkdirSync(run, {recursive: false});
const scratchParent = process.env.ADR_NATIVE_SCRATCH;
const scratch = scratchParent
  ? fs.mkdtempSync(path.join(fs.realpathSync(scratchParent),"task-dock-adr0027-"))
  : run;
const dataDir = path.join(scratch, "isolated-data");
fs.mkdirSync(dataDir);
const webviewDir = path.join(scratch, "isolated-webview");
fs.mkdirSync(webviewDir);
const out = fs.openSync(path.join(run, "tauri.log"), "a");
const save = (name, value) => fs.writeFileSync(path.join(run, name), JSON.stringify(value,null,2)+"\n");
save("source-and-binary.json", identity);
const report = [];
const pageErrors = [];
let spawnError;
let browser, gui, main, workspace, cdpPort;
const log = (...parts) => {
  const message = new Date().toISOString()+" "+parts.join(" ");
  fs.appendFileSync(path.join(run,"acceptance.log"),message+"\n");
  console.log(message);
};
const wait = (n) => new Promise(r=>setTimeout(r,n));
async function bounded(work, ms, label) {
  let timer;
  try { return await Promise.race([work,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error("deadline "+label)),ms);
    timer.unref();
  })]); }
  finally { clearTimeout(timer); }
}
async function until(read, label, limit=18000) {
  const expire = Date.now()+limit;
  let recent;
  while (Date.now()<expire) {
    if (spawnError) throw spawnError;
    if (gui && gui.exitCode !== null) throw new Error("Native application exited: " + gui.exitCode);
    try { const r=await bounded(read(),Math.min(3500,Math.max(10,expire-Date.now())),label+" attempt"); if(r) return r; } catch(e){ recent=e; }
    await wait(125);
  }
  throw new Error(label + " timeout" + (recent ? ": " + recent.message : ""));
}
const freePort = () => new Promise((resolve,reject) => {
  const server=net.createServer();
  server.once("error",reject);
  server.listen(0,"127.0.0.1",()=>{ const port=server.address().port; server.close(()=>resolve(port)); });
});
const pageByLabel = async (label) => {
  for(const page of browser.contexts().flatMap(c=>c.pages())){
    const which = await bounded(page.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label),2000,"page label").catch(()=>null);
    if(which===label) return page;
  }
  return null;
};
const invoke = async (command,args={}, page=workspace || main) => {
  let timer;
  try {
    return await Promise.race([
      page.evaluate(async ({command,args})=>{
        try { return await window.__TAURI_INTERNALS__.invoke(command,args); }
        catch(error) { throw new Error(command+": "+JSON.stringify(error)); }
      },{command,args}),
      new Promise((_, reject)=>{timer=setTimeout(()=>reject(new Error("IPC timeout "+command)),25000);timer.unref();}),
    ]);
  } finally { clearTimeout(timer); }
};
const workbench = (target,requestId) => invoke("workbench_open_window",{target,requestId,projectId:null},main);
const snapshot = projectId => invoke("project_hub_get_project",{projectId});
const listPlans = projectId => invoke("project_hub_plan_list",{projectId});
const shot = async (file) => {
  assert(workspace);
  await workspace.screenshot({ path:path.join(run,file), timeout:8000, animations:"disabled" });
};
async function scenario(id,label,action) {
  const started = Date.now();
  try {
    const detail = await action();
    report.push({ id,label,status:"PASS",ms:Date.now()-started,detail });
    log("PASS",id,label,detail ? JSON.stringify(detail) : "");
  } catch (error) {
    const screenshot = workspace ? "failure-"+id+".png" : null;
    if (screenshot) await shot(screenshot).catch(()=>{});
    report.push({ id,label,status:"FAIL",ms:Date.now()-started,error:String(error?.stack ?? error),screenshot });
    log("FAIL",id,label,String(error));
  } finally {
    save("results.json", { report, pageErrors });
  }
}
const requireFixture = (value,label) => {
  assert(value, "Prerequisite fixture missing: " + label);
  return value;
};
const newRun = {
  game: "A｜游戏原型（合成验收）",
  novel: "B｜小说资料（合成验收）",
  recovery: "C｜零计划（合成验收）",
  existing: "D｜恢复已有计划（合成验收）",
};
const gameGoal = "ADR-0027 合成验收：游戏垂直切片";
const targetGoal = "ADR-0027 合成验收：本周交付可复核项目目标";
const targetDescription = "仅写入隔离验收数据库，不使用真实项目数据。";
const modal = ()=>workspace.getByRole("dialog",{name:"新建项目",exact:true});
const projectNameTrigger = ()=>workspace.locator(".wb-topbar-context").getByRole("combobox");
const planBox = ()=>workspace.locator(".pm-plan-containers");
const management = ()=>workspace.locator(".pm-panel");
async function gotoModule(exact) {
  const button = workspace.locator(".section-nav").getByRole("button",{ name:exact,exact:true });
  await button.first().click({timeout:6500});
}
async function gotoProject(name) {
  const trigger=projectNameTrigger();
  if ((await trigger.innerText()).includes(name)) return;
  await trigger.click();
  await workspace.getByRole("option").filter({hasText:name}).first().click();
  await until(async ()=>(await trigger.innerText()).includes(name), "project selection " + name, 10000);
}
async function waitOwner(name) {
  await until(async () => (await projectNameTrigger().innerText()).includes(name), "project owner " + name);
}
async function openCreation(name) {
  await workspace.getByRole("button",{name:"打开快速创建菜单",exact:true}).click();
  await workspace.getByRole("menuitem",{name:"新建项目",exact:true}).click();
  const dialog=modal();
  await dialog.getByRole("textbox",{name:"项目名称",exact:true}).fill(name);
  return dialog;
}
const draftView = (dialog) => dialog.getByLabel("创建草案预览");
const typePicker = (dialog) => dialog.getByRole("combobox",{name:"项目类型",exact:true});
async function chooseKind(dialog,kind) {
  await typePicker(dialog).click();
  await workspace.getByRole("option",{name:kind,exact:true}).click();
}
async function generate(dialog,idea) {
  await dialog.getByRole("textbox",{name:"项目想法",exact:true}).fill(idea);
  await dialog.getByRole("button",{name:"生成草案",exact:true}).click();
  return draftView(dialog);
}
async function createdByName(name) {
  const listing=await invoke("workspace_project_list",{status:null});
  const matches=listing.projects.filter(p=>p.name===name);
  assert.equal(matches.length,1,"Exactly one persisted project with fixture name");
  return snapshot(matches[0].id);
}
async function createViaUI(dialog,name) {
  await dialog.getByRole("button",{name:"确认",exact:true}).click();
  await dialog.waitFor({state:"hidden",timeout:16000});
  const snap=await createdByName(name);
  assert(snap.planId && snap.planId !== snap.project.id,"Project root ID and plan ID must be distinct");
  return snap;
}
async function seedRootWithoutActive(name, withoutPlans, keepPlanFlag=false) {
  const saved=await invoke("workspace_project_save",{
    id:null,name,kind:"novel",rootPath:null,devProjectId:null,note:"synthetic-adr-fixture",
  });
  const before=await snapshot(saved.project.id);
  assert(before.planId,"Old write entry must create one plan; fixture resets only this synthetic record");
  assert.equal(before.features.length+before.phases.length+before.milestones.length+before.tasks.length+before.goals.length+before.capabilities.length+before.deliverables.length,0,"Fixture only manipulates empty data");
  // This is not product recovery. It recreates imported historical states ONLY in
  // the database created for this exact run; the real Tauri commands below recover them.
  const localDb = fs.realpathSync(path.join(dataDir,"task-dock.db"));
  assert.equal(path.dirname(localDb), fs.realpathSync(dataDir));
  const db=new DatabaseSync(localDb);
  try {
    db.exec("PRAGMA busy_timeout=3500; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
    const clear=db.prepare("UPDATE workspace_projects SET active_plan_id=NULL WHERE id=? AND name=? AND active_plan_id=?");
    assert.equal(clear.run(before.project.id,name,before.planId).changes,1);
    if (!keepPlanFlag || withoutPlans) {
      const edit=withoutPlans
        ? db.prepare("DELETE FROM planning_projects WHERE id=? AND workspace_project_id=?")
        : db.prepare("UPDATE planning_projects SET is_active=0 WHERE id=? AND workspace_project_id=?");
      assert.equal(edit.run(before.planId,before.project.id).changes,1);
    }
    db.exec("COMMIT");
  } catch(error){
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  } finally { db.close(); }
  const broken = await snapshot(before.project.id);
  assert.equal(broken.project.activePlanId,null);
  assert.equal(broken.planId, keepPlanFlag ? before.planId : null);
  const candidates=await listPlans(before.project.id);
  assert.equal(candidates.length, withoutPlans ? 0 : 1);
  log("FIXTURE",name,withoutPlans ? "zero plans" : keepPlanFlag ? "missing root pointer; existing plan remains active" : "none active");
  return {id:broken.project.id, oldPlan:before.planId, oldPlanRevision:candidates[0]?.revision, revision:broken.project.revision};
}
const goByNative=async (target,requestId) => {
  const acceptance=await workbench(target,requestId);
  assert.equal(acceptance.requestId,requestId);
  if(target.projectId && target.name) await waitOwner(target.name);
  return acceptance.requestId;
};

try {
  log("Dev binary:", identity.exe, "SHA256:", identity.exeSha256);
  cdpPort=await freePort();
  gui=spawn(identity.exe,[],{
    cwd:repoDir,
    env:{ ...process.env, TASK_DOCK_DATA_DIR:dataDir, WEBVIEW2_USER_DATA_FOLDER:webviewDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+cdpPort, NO_PROXY:"127.0.0.1,localhost" },
    stdio:["ignore",out,out], windowsHide:true,
  });
  gui.once("error", error => { spawnError = error; });
  log("isolated pid",gui.pid,"CDP",cdpPort);
  await until(async()=> (await fetch("http://127.0.0.1:"+cdpPort+"/json/list",{signal:AbortSignal.timeout(1000)})).ok,"WebView2 CDP",26000);
  browser=await chromium.connectOverCDP("http://127.0.0.1:"+cdpPort);
  main=await until(()=>pageByLabel("main"),"Tauri main window",45000);
  const skip=main.getByRole("button",{name:"跳过引导",exact:true});
  const launch=main.getByRole("button",{name:"工作空间",exact:true}).first();
  await until(()=>fs.readFileSync(path.join(run,"tauri.log"),"utf8").includes("窗口辅助模块初始化完成"),"Tauri main setup",90000);
  await launch.waitFor({timeout:45000});
  if(await skip.isVisible().catch(()=>false)) await skip.click({timeout:7000}).catch(()=>{});
  log("Tauri setup completed; startup UI rendered");
  await launch.click({timeout:7000}).catch(error=>log("native workspace launcher:",String(error)));
  if(!await until(()=>pageByLabel("workspace"),"Workspace through visible launcher",8000).catch(()=>null)){
    void invoke("open_project_workspace_window",{projectId:null,requestId:1},main)
      .catch(error=>log("opening workspace:",String(error)));
  }
  try {
    workspace=await until(()=>pageByLabel("workspace"),"Tauri workspace window",32000);
  } catch(firstOpen) {
    log("First native workspace launch did not materialize; reloading isolated main",String(firstOpen));
    await main.reload({waitUntil:"domcontentloaded",timeout:12000});
    main=await until(()=>pageByLabel("main"),"main WebView after reload",15000);
    if(await skip.isVisible().catch(()=>false)) await skip.click({timeout:7000}).catch(()=>{});
    void invoke("open_project_workspace_window",{projectId:null,requestId:2},main)
      .catch(error=>log("opening workspace after reload:",String(error)));
    workspace=await until(()=>pageByLabel("workspace"),"Tauri workspace after reload",32000);
  }
  workspace.setDefaultTimeout(7500);
  workspace.on("pageerror",(error)=>pageErrors.push(String(error)));
  await workspace.setViewportSize({width:1440,height:900});
  await workspace.getByRole("button",{name:"打开快速创建菜单",exact:true}).waitFor({timeout:35000});
  assert((new URL(workspace.url())).port === (new URL(devUrl)).port, "Must render current Vite Dev frontend; release assets not accepted here");
  log("native + current Vite Dev:",workspace.url());
  const existing=await seedRootWithoutActive(newRun.existing,false,true);
  const recovery=await seedRootWithoutActive(newRun.recovery,true);
  const native = await invoke("app_build_info",{},main).catch(()=>null);
  save("native-preflight.json",{ native, newRecoveryCommands:true, appUrl:workspace.url() });
  let game, novel, secondPlan;
  const novelIdea="我想写一部以世界观和人物塑造为重点的长篇小说。";
  const gameIdea="我想开发一款 2D Roguelike 游戏，先完成试玩版本。";

  await scenario("01","游戏草案锁定项目类型、保留取消项、真实创建游戏项目",async()=>{
    const dlg=await openCreation(newRun.game);
    await dlg.getByPlaceholder("一句话说明这个项目要达成什么").fill(gameGoal);
    await chooseKind(dlg,"游戏");
    const preview=await generate(dlg,gameIdea);
    assert.match(await preview.innerText(),/类型\s*游戏/);
    assert(await typePicker(dlg).isDisabled(),"Project type picker is not locked");
    const ideaInput=dlg.getByRole("textbox",{name:"项目想法",exact:true});
    assert(await ideaInput.isDisabled(),"Original idea is not locked");
    assert.equal(await ideaInput.inputValue(),gameIdea);
    const disabledClicks=await typePicker(dlg).isDisabled();
    assert(await dlg.getByRole("checkbox",{name:/按项目类型生成初始/}).isDisabled(), "Template remains enabled despite a generated draft");
    const list=preview.locator(".wb-create-draft-list");
    const excluded=(await list.locator("label").first().innerText()).trim();
    await list.getByRole("checkbox").first().uncheck();
    assert(!(await list.getByRole("checkbox").first().isChecked()));
    assert(await dlg.getByRole("button",{name:"生成草案",exact:true}).isDisabled(),"Can silently discard edits by regenerating while locked");
    await shot("01-game-draft-lock.png");
    game=await createViaUI(dlg,newRun.game);
    assert.equal(game.project.kind,"game");
    assert(game.phases.length>0);
    assert(game.features.every(f=>f.title!==excluded),"An excluded feature was persisted");
    assert(!game.phases.some(p=>p.name==="世界观"),"A game project got a novel phase");
    return { projectKind:game.project.kind, phases:game.phases.map(p=>p.name), excluded, disabledClicks };
  });

  await scenario("02","显式清除游戏草案后可切小说，提交实际小说阶段",async()=>{
    const dlg=await openCreation(newRun.novel);
    const goalField=dlg.getByPlaceholder("一句话说明这个项目要达成什么");
    await chooseKind(dlg,"游戏");
    await generate(dlg,gameIdea);
    assert.match(await goalField.inputValue(),/Roguelike|试玩/,"Fixture must autofill a game goal");
    await dlg.getByRole("button",{name:"清除草案",exact:true}).click();
    assert.equal(await draftView(dlg).count(),0);
    assert.equal(await goalField.inputValue(),"","Clearing a draft did not clear its unchanged autogenerated goal");
    assert(!(await typePicker(dlg).isDisabled()));
    assert(!(await dlg.getByRole("textbox",{name:"项目想法",exact:true}).isDisabled()));
    await chooseKind(dlg,"小说");
    assert.match(await (await generate(dlg,novelIdea)).innerText(),/类型\s*小说/);
    assert.match(await goalField.inputValue(),/世界观|长篇小说/,"Novel draft did not autofill a novel goal");
    await shot("02-novel-draft-after-clear.png");
    novel=await createViaUI(dlg,newRun.novel);
    assert.equal(novel.project.kind,"novel");
    assert(novel.phases.some(p=>p.name==="世界观"),"No novel worldbuilding phase persisted");
    const goalTitles=novel.goals.map(goal=>goal.title);
    assert.match(novel.project.goal,/世界观|长篇小说/);
    assert(goalTitles.some(title=>/世界观|长篇小说/.test(title)),"No novel structured goal persisted");
    assert(![novel.project.goal,...goalTitles].some(goal=>/Roguelike|试玩版本/.test(goal)),"Game goal leaked into the newly created novel root or structured goal");
    return {projectKind:novel.project.kind,phases:novel.phases.map(p=>p.name),goal:novel.project.goal,structuredGoals:goalTitles,gameGoalLeaked:false};
  });

  await scenario("03","有计划但无 active：在现有管理面板恢复本项目已有计划",async()=>{
    await goByNative({tab:"workspace",projectId:existing.id},19003);
    await waitOwner(newRun.existing);
    await gotoModule("项目管理");
    await planBox().getByRole("button",{name:"激活计划",exact:true}).click();
    const confirm=workspace.getByRole("dialog",{name:"激活此计划？",exact:true});
    await confirm.getByRole("button",{name:"确认激活",exact:true}).click();
    const restored=await until(async()=> {
      const current=await snapshot(existing.id);
      return current.project.activePlanId === existing.oldPlan ? current : null;
    },"Existing plan pointer restored");
    assert.equal(restored.project.revision,existing.revision+1,"Pointer repair increments project root revision exactly once");
    await planBox().getByText(/当前计划/).first().waitFor();
    const plans=await listPlans(existing.id);
    assert.equal(plans.length,1);
    assert.equal(plans[0].id,existing.oldPlan);
    assert.equal(plans[0].revision,existing.oldPlanRevision,"Already active plan retains its independent revision");
    await shot("03-existing-plan-recovery.png");
    return {count:plans.length,originalReactivated:true,rootRevision:[existing.revision,restored.project.revision],unchangedPlanRevision:plans[0].revision};
  });

  await scenario("04","无任何计划：明确操作后创建并同事务激活",async()=>{
    await goByNative({tab:"workspace",projectId:recovery.id},19004);
    await waitOwner(newRun.recovery);
    await gotoModule("项目管理");
    await planBox().getByText("本项目还没有计划。",{exact:true}).waitFor();
    await shot("04-no-plan-recovery-before.png");
    await planBox().getByRole("button",{name:"创建并激活新计划",exact:true}).click();
    const confirm=workspace.getByRole("dialog",{name:"创建并激活新计划？",exact:true});
    await confirm.getByRole("button",{name:"创建并激活",exact:true}).click();
    const active=await until(async()=> {
      const snap=await snapshot(recovery.id);
      return snap.planId && snap.project.activePlanId===snap.planId ? snap : null;
    },"New plan atomically activated");
    secondPlan=active.planId;
    const list=await listPlans(recovery.id);
    assert.equal(list.length,1);
    assert.equal(list[0].id,secondPlan);
    assert.equal(list[0].projectId,recovery.id);
    assert.notEqual(recovery.id,secondPlan);
    assert(active.project.revision>recovery.revision);
    await planBox().getByText(/当前计划/).first().waitFor();
    await shot("04-no-plan-recovery-after.png");
    return {count:list.length,projectIdDistinctFromPlanId:true,projectRevision:[recovery.revision,active.project.revision]};
  });

  await scenario("05","同一项目创建第二计划并切回第一计划，拒绝跨项目计划",async()=>{
    requireFixture(secondPlan,"first plan for C");
    await planBox().getByRole("button",{name:"创建并激活新计划",exact:true}).click();
    await workspace.getByRole("dialog",{name:"创建并激活新计划？",exact:true}).getByRole("button",{name:"创建并激活",exact:true}).click();
    const re=await until(async()=>{
      const snap=await snapshot(recovery.id);
      const current=snap.planId;
      return current && current!==secondPlan ? snap : null;
    },"Second plan activated");
    const both=await listPlans(recovery.id);
    assert.equal(both.length,2);
    assert(both.every(p=>p.projectId===recovery.id));
    await assert.rejects(invoke("project_hub_plan_activate", {projectId:recovery.id,planId:existing.oldPlan,expectedProjectRevision:re.project.revision}));
    assert.equal((await snapshot(recovery.id)).planId,re.planId,"Cross-project attempt changed active plan");
    await planBox().getByRole("button",{name:"激活计划",exact:true}).click();
    await workspace.getByRole("dialog",{name:"激活此计划？",exact:true}).getByRole("button",{name:"确认激活",exact:true}).click();
    const active=await until(async()=>{
      const snap=await snapshot(recovery.id);
      return snap.planId===secondPlan ? snap : null;
    },"First plan reactivated");
    await planBox().getByRole("list",{name:"其他计划",exact:true}).locator("li").waitFor();
    const labels=await planBox().locator("li strong").allTextContents();
    assert.deepEqual([...labels].sort(),["计划 1","计划 2"]);
    assert.equal(await planBox().locator("li time").count(),4);
    assert(active.project.revision>re.project.revision);
    await shot("05-plan-switch.png");
    return {count:both.length,crossProjectActivationRejected:true,switchedToPrevious:true};
  });

  await scenario("06","项目设置目标保存并回读；计划版本与项目根独立",async()=>{
    requireFixture(novel,"novel project B");
    await gotoProject(newRun.novel);
    await gotoModule("项目设置");
    const form=workspace.getByRole("region",{name:"项目目标资料",exact:true});
    const before=await snapshot(novel.project.id);
    const planBefore=(await listPlans(novel.project.id)).find(p=>p.id===before.planId);
    await form.getByRole("button",{name:"编辑目标资料",exact:true}).click();
    await form.getByRole("textbox",{name:"项目目标",exact:true}).fill(targetGoal);
    await form.getByRole("textbox",{name:"项目描述",exact:true}).fill(targetDescription);
    await form.getByRole("button",{name:"保存目标资料",exact:true}).click();
    await form.getByText(targetGoal,{exact:true}).waitFor();
    const refreshed=await snapshot(novel.project.id);
    const planAfter=(await listPlans(novel.project.id)).find(p=>p.id===refreshed.planId);
    assert.equal(refreshed.project.goal,targetGoal);
    assert.equal(refreshed.project.description,targetDescription);
    assert(refreshed.project.revision>before.project.revision);
    assert.equal(refreshed.planId,before.planId);
    assert(planBefore && planAfter);
    assert.equal(planAfter.revision,planBefore.revision);
    await shot("06-project-goal-saved.png");
    return {projectRevision:[before.project.revision,refreshed.project.revision],planRevision:planAfter.revision};
  });

  await scenario("07","A→B→C 与导航上下文隔离",async()=>{
    requireFixture(game,"game project A");
    requireFixture(novel,"novel project B");
    const visited=[];
    for(const [name,id] of [[newRun.game,game.project.id],[newRun.novel,novel.project.id],[newRun.recovery,recovery.id]]){
      await gotoProject(name);
      await gotoModule("项目管理");
      await management().getByRole("heading",{name:"项目管理",exact:true}).waitFor();
      const expected=(await listPlans(id)).map(plan=>plan.name).sort();
      await until(async()=> (await planBox().locator("li strong").count()) === expected.length,
        "Visible plan row count matches selected project");
      for(const title of new Set(expected)) await planBox().getByText(title,{exact:false}).first().waitFor();
      const current=await snapshot(id);
      assert.equal(current.project.name,name);
      if (current.project.goal) {
        await management().getByRole("region",{name:"项目根目标",exact:true})
          .getByText(current.project.goal,{exact:true}).waitFor();
      }
      visited.push({name,planCount:expected.length,visiblePlanNames:expected});
    }
    await shot("07-project-a-b-c-final.png");
    return visited;
  });

  await scenario("08","旧 roadmap 深链落到 workspace/项目管理，精确展开功能",async()=>{
    requireFixture(game,"game project A");
    const feature=await until(async()=> (await snapshot(game.project.id)).features[0],"Feature in game plan");
    const ack=await goByNative({tab:"roadmap",projectId:game.project.id,objectId:feature.id},19008);
    await waitOwner(newRun.game);
    const embed=management().getByRole("region",{name:"规划编辑（复用 PlanningWorkspace）"});
    const card=embed.locator("[data-feature-id]").filter({hasText:feature.title}).first();
    await card.waitFor({timeout:16000});
    assert.equal(await card.getAttribute("data-feature-id"),feature.id);
    const toggle=card.locator('.planning-card-head[aria-expanded="true"]');
    await toggle.waitFor({timeout:10000});
    await toggle.evaluate(node=>node.scrollIntoView({block:"center",inline:"nearest"}));
    await until(async()=>await toggle.evaluate(node=>{
      const area = node.getBoundingClientRect();
      return area.top>=45 && area.bottom<=innerHeight && area.width>0;
    }),"Expanded feature header in screenshot viewport",6500);
    await shot("08-roadmap-deep-link.png");
    return {requestAccepted:ack,realRoute:"workspace",exactFeature:true,featureTitle:feature.title,headerInViewport:true};
  });

  await scenario("09","Global / Immersive 来回，920px 窄窗布局",async()=>{
    requireFixture(novel,"novel project B");
    await gotoProject(newRun.novel);
    await gotoModule("项目管理");
    const enter=workspace.getByRole("button",{name:"沉浸模式",exact:true});
    await enter.waitFor();
    assert.equal(await workspace.locator('[data-workspace-immersive="true"]').count(),0);
    await shot("09-global.png");
    await enter.click();
    await workspace.locator('[data-workspace-immersive="true"]').waitFor();
    await workspace.locator(".section-nav").getByRole("button",{name:"项目管理",exact:true}).first().waitFor();
    await shot("09-immersive.png");
    await workspace.getByRole("button",{name:"退出沉浸",exact:true}).click();
    await enter.waitFor();
    assert.equal(await workspace.locator('[data-workspace-immersive="true"]').count(),0);
    await workspace.setViewportSize({width:920,height:720});
    await workspace.locator(".pm-plan-containers").waitFor();
    const bounds=await workspace.evaluate(()=>({
      width:innerWidth,documentWidth:document.documentElement.scrollWidth,
      planWidth:document.querySelector(".pm-plan-containers")?.getBoundingClientRect().width,
    }));
    assert(bounds.planWidth>0);
    assert(bounds.documentWidth<=bounds.width+1,"Horizontal page overflow at narrow viewport: "+JSON.stringify(bounds));
    await shot("09-narrow-920.png");
    return bounds;
  });

  await scenario("10","归档计划可保留、恢复或明确激活；归属限制不变",async()=>{
    await gotoProject(newRun.recovery);
    await gotoModule("项目管理");
    const before=await snapshot(recovery.id);
    const other=(await listPlans(recovery.id)).find(plan=>plan.id!==before.planId);
    assert(other,"second plan required");
    const archivedList=planBox().getByRole("list",{name:"归档计划",exact:true});
    const restoreButton=()=>archivedList.getByRole("button",{name:/恢复计划/});
    const openRestore=async (activate)=>{
      await restoreButton().click();
      const dialog=workspace.getByRole("dialog",{name:"恢复此计划？",exact:true});
      const choice=dialog.getByRole("checkbox",{name:"恢复后设为当前计划"});
      assert(!(await choice.isChecked()),"restore defaults not to activating");
      if (activate) await choice.check();
      await dialog.getByRole("button",{name:"确认恢复",exact:true}).click();
      await dialog.waitFor({state:"hidden"});
    };
    const refresh=async (requestId)=>{
      await workspace.reload({waitUntil:"domcontentloaded"});
      await goByNative({tab:"workspace",projectId:recovery.id},requestId);
      await waitOwner(newRun.recovery);
      await gotoModule("项目管理");
    };
    await invoke("planning_archive_project",{id:other.id,archived:true});
    await refresh(19010);
    await archivedList.getByText("已归档",{exact:false}).waitFor();
    await shot("10-archived-before-restore.png");
    await assert.rejects(invoke("project_hub_plan_restore",{projectId:existing.id,planId:other.id,
      expectedProjectRevision:(await snapshot(existing.id)).project.revision,activate:false}));
    await openRestore(false);
    await archivedList.waitFor({state:"hidden"});
    assert.equal((await snapshot(recovery.id)).planId,before.planId);
    assert.equal((await listPlans(recovery.id)).find(plan=>plan.id===other.id).archived,false);
    await invoke("planning_archive_project",{id:other.id,archived:true});
    await refresh(19011);
    await openRestore(true);
    assert.equal((await snapshot(recovery.id)).planId,other.id);
    assert.equal((await listPlans(recovery.id)).find(plan=>plan.id===other.id).archived,false);
    await shot("10-restored-and-activated.png");
    const previous=before.planId;
    await invoke("planning_archive_project",{id:previous,archived:true});
    await invoke("workspace_project_set_status",{id:recovery.id,status:"archived"});
    const archivedRoot=await snapshot(recovery.id);
    assert.equal(archivedRoot.project.status,"archived");
    await assert.rejects(invoke("project_hub_plan_restore",{projectId:recovery.id,planId:previous,
      expectedProjectRevision:archivedRoot.project.revision,activate:true}));
    assert.equal((await listPlans(recovery.id)).find(plan=>plan.id===previous).archived,true);
    await invoke("workspace_project_set_status",{id:recovery.id,status:"active"});
    await refresh(19012);
    return {preservedCurrentWithoutOptIn:true,activatedWithOptIn:true,crossProjectRejected:true,archivedRootRejected:true};
  });

  await scenario("11","真实 SQLite 提交后丢失 IPC 响应，先核对再恢复且不重复创建",async()=>{
    await gotoProject(newRun.recovery);
    await gotoModule("项目管理");
    const start=await snapshot(recovery.id);
    const before=await listPlans(recovery.id);
    await workspace.evaluate(()=>{
      const realFetch=window.fetch;
      const native=window.__TAURI_INTERNALS__;
      const fault={create:0,reconcile:0,writeCommitted:false,restore:()=>{window.fetch=realFetch;}};
      window.__adrReplyFault=fault;
      window.fetch=async function(resource, options){
        const url=String(typeof resource==="string"?resource:resource?.url??resource);
        const create=url===native.convertFileSrc("project_hub_plan_create","ipc");
        const reconcile=url===native.convertFileSrc("project_hub_plan_find_created","ipc");
        const response=await realFetch.call(window,resource,options);
        if (!create&&!reconcile) return response;
        if(create) fault.create++; else fault.reconcile++;
        // Forward every call to actual Tauri and drop only the selected successful
        // response; use Tauri's explicit error channel rather than rejecting fetch
        // (a fetch rejection would automatically resubmit via postMessage).
        if ((create?fault.create:fault.reconcile)!==1 || response.headers.get("Tauri-Response")!=="ok") return response;
        if (create) fault.writeCommitted=true;
        const body=await response.json();
        if (create) fault.createdId=body.id;
        return new Response(JSON.stringify({type:"unavailable",message:"隔离验收：已提交，模拟丢失响应"}),{
          status:200,headers:{"content-type":"application/json","Tauri-Response":"error"},
        });
      };
    });
    try {
      await planBox().getByRole("button",{name:"创建并激活新计划",exact:true}).click();
      await workspace.getByRole("dialog",{name:"创建并激活新计划？",exact:true})
        .getByRole("button",{name:"创建并激活",exact:true}).click();
      const pending=workspace.getByRole("dialog",{name:"核实上次创建？",exact:true});
      await pending.getByRole("alert").filter({hasText:/暂时无法核实/}).waitFor();
      const committed=await snapshot(recovery.id);
      const afterLoss=await listPlans(recovery.id);
      assert.equal(afterLoss.length,before.length+1);
      assert.equal(committed.project.revision,start.project.revision+1);
      await shot("11-response-lost-pending.png");
      await pending.getByRole("button",{name:"核实并继续",exact:true}).click();
      await planBox().getByRole("status").filter({hasText:/已核实.*未重复创建/}).waitFor();
      const afterCheck=await snapshot(recovery.id);
      assert.equal((await listPlans(recovery.id)).length,before.length+1);
      assert.equal(afterCheck.project.revision,committed.project.revision);
      const counts=await workspace.evaluate(()=>{
        const {create,reconcile,writeCommitted,createdId}=window.__adrReplyFault;
        return {create,reconcile,writeCommitted,createdId};
      });
      assert.equal(counts.writeCommitted,true,"custom-protocol injection was not exercised");
      assert.equal(counts.create,1);
      assert.equal(counts.reconcile,2);
      assert.equal(afterCheck.planId,counts.createdId);
      await shot("11-response-lost-reconciled.png");
      return {createCalls:counts.create,lookupCalls:counts.reconcile,createdExactlyOnce:true};
    } finally {
      await workspace.evaluate(()=>window.__adrReplyFault?.restore());
    }
  });

  const profiles=[
    {kind:"game",name:newRun.game,id:game?.project.id,marker:"游戏资源"},
    {kind:"novel",name:newRun.novel,id:novel?.project.id,marker:"写作工作台"},
    {kind:"general",label:"通用",name:"E｜通用（合成验收）",marker:"阶段与里程碑"},
    {kind:"development",label:"开发",name:"F｜开发（合成验收）",marker:"仓库与风险"},
    {kind:"ai_comic",label:"AI 漫剧",name:"G｜漫剧（合成验收）",marker:"剧集"},
  ];
  for(const [index,profile] of profiles.entries()){
    await scenario(String(12+index),"Profile "+profile.kind+"：Global / Immersive × 400/460/600/920 CSS px",async()=>{
      await workspace.setViewportSize({width:1440,height:900});
      const exitButton=workspace.getByRole("button",{name:"退出沉浸",exact:true});
      if(await exitButton.isVisible()) await exitButton.click();
      if(!profile.id){
        // Use the current production create UI, not the old workspace save
        // command (that fixture command does not refresh the open window's list).
        const dialog=await openCreation(profile.name);
        await chooseKind(dialog,profile.label);
        const result=await createViaUI(dialog,profile.name);
        profile.id=result.project.id;
      } else {
        await goByNative({tab:"workspace",projectId:profile.id},19100+index);
      }
      await waitOwner(profile.name);
      assert.equal((await snapshot(profile.id)).project.kind,profile.kind);
      const marker=workspace.locator(".section-nav").getByRole("button",{name:profile.marker,exact:true});
      // Some labels can be nested in a collapsed group; attachment (not just
      // a type badge) verifies the declared navigation entry.
      await marker.first().waitFor({state:"attached"});
      await gotoModule("项目管理");
      const plan=planBox().getByRole("list",{name:"当前计划",exact:true});
      await plan.getByText("计划 1",{exact:true}).waitFor();
      assert.equal(await plan.locator("li").count(),1);
      assert.equal(await planBox().getByRole("list",{name:"其他计划",exact:true}).count(),0);
      const readings=[];
      for(const mode of ["global","immersive"]){
        await workspace.setViewportSize({width:1440,height:900});
        if(mode==="immersive") await workspace.getByRole("button",{name:"沉浸模式",exact:true}).click();
        const immersive=workspace.locator('[data-workspace-immersive="true"]');
        await immersive.waitFor({state:mode==="immersive"?"visible":"hidden"});
        for(const width of [920,600,460,400]){
          let dialog;
          try {
          await workspace.setViewportSize({width,height:760});
          await until(()=>workspace.evaluate(expected=>innerWidth===expected,width),"CSS viewport width "+width,4000);
          const action=planBox().getByRole("button",{name:"创建并激活新计划",exact:true});
          await action.scrollIntoViewIfNeeded();
          if (width===400) await shot(profile.kind+"-"+mode+"-400-plan.png");
          dialog=workspace.getByRole("dialog",{name:"创建并激活新计划？",exact:true});
          await action.click();
          const confirm=dialog.getByRole("button",{name:"创建并激活",exact:true});
          await confirm.waitFor();
          const metrics=await confirm.evaluate(button=>{
            const rect=button.getBoundingClientRect();
            return {width:innerWidth,documentWidth:document.documentElement.scrollWidth,
              buttonLeft:rect.left,buttonRight:rect.right,buttonTop:rect.top,buttonBottom:rect.bottom,
              height:innerHeight};
          });
          assert.equal(metrics.width,width);
          assert(metrics.documentWidth<=width+1,JSON.stringify(metrics));
          assert(metrics.buttonLeft>=-1&&metrics.buttonRight<=width+1&&metrics.buttonTop>=0&&metrics.buttonBottom<=metrics.height,JSON.stringify(metrics));
          await shot(profile.kind+"-"+mode+"-"+width+".png");
          await workspace.keyboard.press("Escape");
          await dialog.waitFor({state:"hidden"});
          readings.push({mode,width,...metrics,status:"PASS"});
          } catch(error) {
            const screenshot=profile.kind+"-"+mode+"-"+width+"-failed.png";
            await shot(screenshot).catch(()=>{});
            readings.push({mode,width,status:"FAIL",error:String(error),screenshot});
            if(dialog&&await dialog.isVisible().catch(()=>false)){
              await workspace.keyboard.press("Escape").catch(()=>{});
              await dialog.waitFor({state:"hidden"}).catch(()=>{});
            }
          }
        }
      }
      save("viewport-"+profile.kind+".json",readings);
      await workspace.setViewportSize({width:1440,height:900});
      await exitButton.click();
      assert.equal((await listPlans(profile.id)).length,1,"layout interactions must not write a plan");
      assert(!readings.some(row=>row.status==="FAIL"),JSON.stringify(readings.filter(row=>row.status==="FAIL")));
      return readings;
    });
  }

  const after=await preflight();
  const stable=after.exeSha256===identity.exeSha256 && after.head===identity.head
    && after.scopedDiffSha256===identity.scopedDiffSha256
    && JSON.stringify(after.newSourceFiles)===JSON.stringify(identity.newSourceFiles);
  save("postflight.json",{stable,head:after.head,exeSha256:after.exeSha256,
    scopedDiffSha256:after.scopedDiffSha256,newSourceFiles:after.newSourceFiles});
  assert(stable,"ADR source scope or executable changed during the run; results are not acceptance evidence");
  if (pageErrors.length) {
    log("UNCAUGHT PAGE ERRORS",JSON.stringify(pageErrors));
    process.exitCode=1;
  }
  assert.equal(report.length,16);
  if(report.some(x=>x.status==="FAIL")) process.exitCode=1;
} catch(error) {
  log("PRECONDITION OR HARNESS BLOCKED",String(error?.stack ?? error));
  save("harness-error.json",{error:String(error?.stack ?? error)});
  if(workspace) await shot("harness-blocked.png").catch(()=>{});
  else if(main) await main.screenshot({path:path.join(run,"startup-blocked.png"),timeout:6000}).catch(()=>{});
  process.exitCode=1;
} finally {
  save("results.json",{ report,pageErrors });
  if(browser) await bounded(browser.close(),2500,"browser close").catch(()=>{});
  if(gui && gui.exitCode===null) gui.kill();
  fs.closeSync(out);
  log("finished",run,"exit",process.exitCode || 0);
}
