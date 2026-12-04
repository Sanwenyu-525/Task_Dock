
// Synthetic Windows Tauri + WebView2 acceptance. Run from repository root.
// Reuses the supplied Debug executable/current Vite, never starts a build or touches user data.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";

assert(process.platform === "win32", "Requires a real Windows WebView2 installation");
const repo = process.cwd();
const exe = fs.realpathSync(process.env.ADR_NATIVE_EXE ?? "");
const vite = process.env.ADR_VITE_URL ?? "http://localhost:1420";
assert.equal(path.extname(exe).toLowerCase(), ".exe");
assert(/^[a-f0-9]{64}$/i.test(process.env.ADR_NATIVE_SHA256 ?? ""), "Pin the fresh Debug SHA before running");
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const exeSha = sha(fs.readFileSync(exe));
assert.equal(exeSha, process.env.ADR_NATIVE_SHA256.toLowerCase());
const scope = ["src/workbench/ProjectPlanContainers.tsx", "src/lib/bridge.ts",
  "src/lib/projectHub/pendingPlanCreate.ts", "src-tauri/src/project_hub/commands.rs",
  "src-tauri/src/project_hub/service/plan_ops.rs"];
const source = () => Object.fromEntries(scope.map(f => [f, sha(fs.readFileSync(f))]));
const sourceBefore = source();
const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding:"utf8" }).trim();
const reportDir = path.join(repo, "docs", "project-hub", "evidence", "adr0027-receipt-20261204", "native-" + Date.now());
const scratchRoot = fs.realpathSync(process.env.ADR_NATIVE_SCRATCH ?? process.env.TEMP);
const scratch = fs.mkdtempSync(path.join(scratchRoot, "taskdock-adr-receipt-"));
const data = path.join(scratch, "db");
const profile = path.join(scratch, "webview");
fs.mkdirSync(data);
fs.mkdirSync(profile);
fs.mkdirSync(reportDir);
const logFile = path.join(reportDir, "tauri.log");
const nativeLog = fs.openSync(logFile, "a");
const steps = [], processes = [], pageErrors = [];
const results = () => fs.writeFileSync(path.join(reportDir,"results.json"),
  JSON.stringify({head,exeSha,sourceBefore,vite,steps,processes,pageErrors}, null, 2)+"\n");
const log = (...words) => {
  const message = new Date().toISOString() + " " + words.join(" ");
  console.log(message);
  fs.appendFileSync(path.join(reportDir,"acceptance.log"),message+"\n");
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function bounded(fn, ms) {
  let timer;
  return Promise.race([Promise.resolve().then(fn), new Promise((_,reject) => {
    timer = setTimeout(() => reject(new Error("deadline after "+ms+" ms")), ms);
  })]).finally(() => clearTimeout(timer));
}
async function until(read, what, timeout=20000) {
  const end = Date.now()+timeout;
  let last;
  do {
    try { const value = await bounded(read, 3200); if (value) return value; }
    catch (error) { last = error; }
    await delay(175);
  } while (Date.now() < end);
  throw new Error(what+" timed out"+(last ? ": "+last : ""));
}
const port = () => new Promise((resolve,reject) => {
  const server = net.createServer();
  server.once("error",reject);
  server.listen(0,"127.0.0.1",() => { const p=server.address().port; server.close(() => resolve(p)); });
});
let app, browser, main, workspace, endpoint, webviewPids, launchCount = 0, request = 19700;
const byLabel = async label => {
  for (const page of browser.contexts().flatMap(context => context.pages())) {
    const value = await bounded(() => page.evaluate(() => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label), 1800).catch(() => null);
    if (value === label) return page;
  }
  return null;
};
const invoke = (cmd,args={}, page=workspace ?? main) => bounded(() => page.evaluate(
  async ({cmd,args}) => {
    try { return await window.__TAURI_INTERNALS__.invoke(cmd,args); }
    catch (error) { throw new Error(cmd+": "+JSON.stringify(error)); }
  }, {cmd,args}), 25000);
const box = () => workspace.locator(".pm-plan-containers");
const projectSelect = () => workspace.locator(".wb-topbar-context").getByRole("combobox");
const button = (scope, text) => scope.getByRole("button",{name:text,exact:true});
const shot = name => workspace.screenshot({path:path.join(reportDir, name+".png"),timeout:5000,animations:"disabled"});
const key = id => "taskdock.projectHub.pendingPlanCreate.v1:"+encodeURIComponent(id);
const pending = id => workspace.evaluate(key => localStorage.getItem(key), key(id));
const snapshot = id => invoke("project_hub_get_project",{projectId:id},main);
const available = id => invoke("project_hub_plan_list",{projectId:id},main);
const lookup = (id,token) => invoke("project_hub_plan_find_created",{projectId:id,clientRequestId:token},main);
const sqlState = id => {
  const dbPath = fs.realpathSync(path.join(data,"task-dock.db"));
  assert.equal(path.dirname(dbPath),fs.realpathSync(data));
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try {
    db.exec("PRAGMA busy_timeout=3500");
    return {
      plans:db.prepare("SELECT id, revision FROM planning_projects WHERE workspace_project_id=? ORDER BY id").all(id),
      project:db.prepare("SELECT active_plan_id, revision FROM workspace_projects WHERE id=?").get(id),
      receipts:db.prepare("SELECT id, json_extract(payload_json, '$.planId') AS plan_id FROM project_events WHERE project_id=? AND kind='plan_created' AND id LIKE 'plan-create-v1:%' ORDER BY id").all(id),
    };
  } finally { db.close(); }
};
async function step(name, action) {
  log("START",name);
  try { steps.push({name,status:"PASS",detail:await action()}); log("PASS",name); }
  catch(error) { steps.push({name,status:"FAIL",error:String(error?.stack ?? error)}); throw error; }
  finally { results(); }
}
async function boot() {
  assert(!app,"The previous isolated app must be shut down before launching another");
  ++launchCount;
  const currentPort = await port();
  endpoint = "http://127.0.0.1:"+currentPort;
  const logOffset = fs.statSync(logFile).size;
  const localEnv = {...process.env, TASK_DOCK_DATA_DIR:data, TASKDOCK_DB_PATH:path.join(data,"task-dock.db"),
    WEBVIEW2_USER_DATA_FOLDER:profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+currentPort,
    NO_PROXY:"127.0.0.1,localhost"};
  app = spawn(exe,[],{cwd:repo,env:localEnv,stdio:["ignore",nativeLog,nativeLog],windowsHide:true});
  let spawnFailure;
  app.once("error",error => { spawnFailure=error; });
  await until(async () => {
    if (spawnFailure) throw spawnFailure;
    return (await fetch(endpoint+"/json/list",{signal:AbortSignal.timeout(1200)})).ok;
  },"WebView2 CDP startup",45000);
  browser=await chromium.connectOverCDP(endpoint,{timeout:10000});
  const browserCdp=await browser.newBrowserCDPSession();
  const info=await browserCdp.send("SystemInfo.getProcessInfo");
  webviewPids=info.processInfo.filter(p=>p.type==="browser").map(p=>p.id);
  assert.equal(webviewPids.length,1,"Must identify the actual WebView2 browser process");
  await browserCdp.detach();
  processes.push({phase:"start",session:launchCount,appPid:app.pid,webviewPid:webviewPids[0],port:currentPort});
  main=await until(()=>byLabel("main"),"Tauri main window",45000);
  await until(()=>fs.readFileSync(logFile).subarray(logOffset).toString("utf8").includes("窗口辅助模块初始化完成"),
    "Tauri setup log",90000);
  const skip=button(main,"跳过引导");
  if(await skip.isVisible().catch(()=>false)) await skip.click({timeout:5000}).catch(()=>{});
  const launch=button(main,"工作空间").first();
  if(await launch.isVisible().catch(()=>false)) await launch.click({timeout:6500}).catch(()=>{});
  workspace=await until(()=>byLabel("workspace"),"visible workspace",7000).catch(()=>null);
  if(!workspace) {
    void invoke("open_project_workspace_window",{projectId:null,requestId:++request},main).catch(error=>log(String(error)));
    workspace=await until(()=>byLabel("workspace"),"native workspace",25000).catch(()=>null);
  }
  if(!workspace) {
    await main.reload({waitUntil:"domcontentloaded",timeout:12000});
    main=await until(()=>byLabel("main"),"reloaded main",14000);
    void invoke("open_project_workspace_window",{projectId:null,requestId:++request},main).catch(error=>log(String(error)));
    workspace=await until(()=>byLabel("workspace"),"native workspace after main reload",30000);
  }
  workspace.setDefaultTimeout(12000);
  workspace.on("pageerror",error=>pageErrors.push(String(error)));
  await workspace.setViewportSize({width:1280,height:860});
  await button(workspace,"打开快速创建菜单").waitFor({timeout:35000});
  assert.equal(new URL(workspace.url()).origin,new URL(vite).origin,"Expected current Dev Vite, not packaged assets");
}
function exists(pid) {
  try { process.kill(pid,0); return true; }
  catch(error) { if(error.code==="ESRCH") return false; throw error; }
}
async function shutdown() {
  if(!app) return;
  const appPid=app.pid, stopped=webviewPids ?? [];
  if(browser) await bounded(()=>browser.close(),3000).catch(()=>{});
  if(app.exitCode===null && app.signalCode===null) {
    const done=once(app,"exit");
    app.kill(); // only this explicitly isolated ChildProcess handle
    await bounded(()=>done,10000);
  }
  await until(async()=>{
    const cdpGone=await fetch(endpoint+"/json/list",{signal:AbortSignal.timeout(700)}).then(()=>false,()=>true);
    return cdpGone && stopped.every(pid=>!exists(pid));
  },"previous isolated WebView2 browser exit",30000);
  assert(app.exitCode !== null || app.signalCode !== null);
  processes.push({phase:"stop",session:launchCount,appPid,webviewPid:stopped[0],cdpDisconnected:true,webviewExited:true});
  app=browser=main=workspace=webviewPids=null;
  results();
}
async function seed(name) {
  const saved=await invoke("workspace_project_save",{
    id:null,name,kind:"novel",rootPath:null,devProjectId:null,note:"synthetic-adr-receipt-fixture",
  },main);
  const id=saved.project.id;
  const before=await snapshot(id);
  const init=sqlState(id);
  assert.equal(init.plans.length,1);
  assert.equal(init.receipts.length,0);
  assert(init.plans.some(plan=>plan.id===before.planId));
  return {id,name,before,init};
}
async function select(fixture) {
  const trigger=projectSelect();
  if(!(await trigger.innerText()).includes(fixture.name)) {
    await trigger.click();
    await workspace.getByRole("option").filter({hasText:fixture.name}).first().click();
  }
  await until(async ()=> (await trigger.innerText()).includes(fixture.name),"selected exact fixture "+fixture.name);
  const management=workspace.locator(".section-nav").getByRole("button",{name:"项目管理",exact:true}).first();
  if(!await box().isVisible().catch(()=>false)) {
    if(!await management.isVisible()) {
      const openProject=button(workspace,"打开项目页");
      if(await openProject.isVisible()) await openProject.click();
      else await button(workspace,"工作空间").first().click();
    }
    await management.click();
  }
  await box().waitFor();
}
async function submit({retry=false}={}) {
  await button(box(),retry?"继续上次创建":"创建并激活新计划").click();
  const dialog=workspace.getByRole("dialog",{name:retry?"核实上次创建？":"创建并激活新计划？",exact:true});
  await button(dialog,retry?"核实并继续":"创建并激活").click();
}
// Test-only WebView IPC interception. A successful write is forwarded to the real
// backend before substituting an explicit Tauri error; fetch rejection would retry
// via a different IPC transport, which is not the failure being tested.
function installFault({create, receiptUnavailable}) {
  if(window.__adrFault) window.__adrFault.restore();
  const real=window.fetch;
  const state={events:[],restore:()=>{window.fetch=real; delete window.__adrFault;}};
  window.__adrFault=state;
  const rejection=()=>new Response(JSON.stringify({type:"unavailable",message:"隔离验收：模拟响应不可用"}),{
    status:200,headers:{"content-type":"application/json","Tauri-Response":"error"},
  });
  window.fetch=async function(resource, options) {
    const msg=String(typeof resource==="string"?resource:resource?.url??resource);
    const native=window.__TAURI_INTERNALS__;
    const command=native && ["project_hub_plan_create","project_hub_plan_find_created"]
      .find(cmd=>msg===native.convertFileSrc(cmd,"ipc"));
    if(!command) return real.call(window,resource,options);
    const args=JSON.parse(options.body);
    const event={command,projectId:args.projectId,requestId:args.clientRequestId};
    state.events.push(event);
    if(command==="project_hub_plan_create" && create==="not_sent") { event.forwarded=false; return rejection(); }
    const response=await real.call(window,resource,options);
    event.forwarded=true;
    if(response.headers.get("Tauri-Response")==="ok") {
      const value=await response.clone().json();
      event.result=value.status ?? value.id;
      if(command==="project_hub_plan_create" && create==="commit_then_drop"){event.planId=value.id; return rejection();}
      if(command==="project_hub_plan_find_created" && receiptUnavailable) return rejection();
    }
    return response;
  };
}
const faultEvents = () => workspace.evaluate(()=>window.__adrFault?.events ?? []);
const storedIntent = async fixture => {
  const token=await pending(fixture.id);
  assert.match(token,/^[A-Za-z0-9_-]{1,128}$/);
  return token;
};

try {
  const frontend=await fetch(new URL("/workspace.html",vite),{signal:AbortSignal.timeout(5000)});
  assert(frontend.ok);
  await boot();
  const committed=await seed("回执 A｜已提交（隔离验收）");
  const terminal=await seed("回执 B｜后续删除（隔离验收）");
  const unsent=await seed("回执 C｜未提交（隔离验收）");
  // Fixture writes happened outside the workspace's React store.
  // Rehydrate the project selector from the real DB before driving the UI.
  await workspace.reload({waitUntil:"domcontentloaded",timeout:18000});
  await button(workspace,"打开快速创建菜单").waitFor({timeout:35000});
  for (const [kind, fixture] of Object.entries({committed,terminal,unsent})) {
    await step(kind+"-capture-real-intent-and-inject-fault",async()=>{
      await select(fixture);
      await workspace.evaluate(installFault,{create:kind==="unsent"?"not_sent":"commit_then_drop",receiptUnavailable:true});
      await submit();
      await workspace.getByRole("alert").filter({hasText:/暂时无法核实创建结果/}).waitFor();
      fixture.token=await storedIntent(fixture);
      const events=await faultEvents();
      assert.deepEqual(events.map(e=>[e.command,e.projectId,e.requestId]),[
        ["project_hub_plan_create",fixture.id,fixture.token],
        ["project_hub_plan_find_created",fixture.id,fixture.token],
      ]);
      const stored=await lookup(fixture.id,fixture.token);
      if(kind==="unsent") {
        assert.equal(events[0].forwarded,false);
        assert.deepEqual(stored,{status:"not_created"});
        assert.deepEqual(sqlState(fixture.id),fixture.init);
      } else {
        assert.equal(stored.status,"created");
        fixture.plan=stored.plan;
        assert.equal(fixture.plan.id,events[0].planId);
        const db=sqlState(fixture.id);
        assert.equal(db.plans.length,2);
        assert.equal(db.receipts.length,1);
        assert.equal(db.receipts[0].plan_id,fixture.plan.id);
        assert.equal(db.project.revision,fixture.init.project.revision+1);
        assert.equal(db.project.active_plan_id,fixture.plan.id);
      }
      await shot(kind+"-pending");
      await workspace.evaluate(()=>window.__adrFault.restore());
      // Distinct navigation prevents the open confirmation dialog blocking selection.
      await workspace.keyboard.press("Escape");
      if(await workspace.getByRole("dialog",{name:"核实上次创建？",exact:true}).isVisible()) {
        await button(workspace.getByRole("dialog",{name:"核实上次创建？",exact:true}),"取消").click();
      }
      return {requestId:fixture.token,createdPlan:fixture.plan?.id ?? null};
    });
  }
  await step("terminal-delete-via-real-planning-command",async()=>{
    await invoke("planning_delete_project",{id:terminal.plan.id},main);
    assert.deepEqual(await lookup(terminal.id,terminal.token),{status:"created_but_deleted"});
    const db=sqlState(terminal.id);
    assert.deepEqual(db.plans.map(row=>row.id),terminal.init.plans.map(row=>row.id));
    assert.equal(db.receipts.length,1);
    assert.equal(db.receipts[0].plan_id,terminal.plan.id);
    return db;
  });
  // C is selected just before reload. Block only lookup responses so no
  // replay may occur and the real durable intent is still present for restart.
  await step("workspace-reload-still-recovers-but-cannot-confirm-when-offline",async()=>{
    await workspace.addInitScript(installFault,{create:"not_sent",receiptUnavailable:true});
    await workspace.reload({waitUntil:"domcontentloaded",timeout:18000});
    await button(workspace,"打开快速创建菜单").waitFor({timeout:30000});
    await select(unsent);
    await box().getByRole("alert").filter({hasText:/暂时无法核实上次创建结果/}).waitFor();
    assert.equal(await pending(unsent.id),unsent.token);
    assert.equal(await button(box(),"创建并激活新计划").count(),0);
    const events=await faultEvents();
    assert(events.some(e=>e.projectId===unsent.id&&e.requestId===unsent.token));
    assert(!events.some(e=>e.command==="project_hub_plan_create"));
    await shot("reload-lookup-unavailable");
    return {sameId:true,noWrite:true};
  });
  await step("fully-stop-app-and-webview-then-relaunch-same-profile",async()=>{
    const old=processes.find(p=>p.phase==="start");
    await shutdown();
    await boot();
    const current=processes.findLast(p=>p.phase==="start");
    assert.notEqual(current.appPid,old.appPid);
    assert.notEqual(current.webviewPid,old.webviewPid);
    for(const f of [committed,terminal,unsent]) assert.equal(await pending(f.id),f.token);
    assert(processes.some(p=>p.phase==="stop"&&p.appPid===old.appPid&&p.webviewExited));
    return {previous:old,current,sameIsolatedDatabaseAndProfile:true};
  });
  await step("restart-committed-receipt-recovers-original-plan-without-write",async()=>{
    await workspace.evaluate(installFault,{create:"pass",receiptUnavailable:false});
    await select(committed);
    await box().getByText(/已核实：该请求已经创建计划，未重复创建/).waitFor();
    assert.equal(await pending(committed.id),null);
    assert.equal(await pending(terminal.id),terminal.token);
    assert.equal(await pending(unsent.id),unsent.token);
    const db=sqlState(committed.id);
    assert.equal(db.plans.length,2);
    assert.equal(db.receipts.length,1);
    assert.equal(db.project.active_plan_id,committed.plan.id);
    assert.equal(db.project.revision,committed.init.project.revision+1);
    assert.equal((await lookup(committed.id,committed.token)).plan.id,committed.plan.id);
    const events=await faultEvents();
    assert(events.some(e=>e.command==="project_hub_plan_find_created"&&e.projectId===committed.id&&e.requestId===committed.token));
    assert(!events.some(e=>e.command==="project_hub_plan_create"));
    await shot("restart-committed-recovered");
    return db;
  });
  await step("restart-terminal-abandon-is-explicit-and-does-not-delete-receipt",async()=>{
    await select(terminal);
    await box().getByText(/该计划后来被删除/).waitFor();
    assert.equal(await pending(terminal.id),terminal.token);
    assert.equal(await button(box(),"创建并激活新计划").count(),0);
    await shot("restart-terminal-receipt");
    const original=sqlState(terminal.id);
    await button(box(),"放弃旧请求").click();
    const confirm=workspace.getByRole("dialog",{name:"放弃已终结的创建请求？",exact:true});
    await confirm.waitFor();
    assert.equal(await pending(terminal.id),terminal.token);
    await button(confirm,"确认放弃").click();
    await box().getByText(/已放弃旧请求/).waitFor();
    assert.equal(await pending(terminal.id),null);
    assert.deepEqual(sqlState(terminal.id),original);
    assert.deepEqual(await lookup(terminal.id,terminal.token),{status:"created_but_deleted"});
    await submit();
    await box().getByText("已创建并激活计划",{exact:true}).waitFor();
    assert.equal(await pending(terminal.id),null);
    const call=(await faultEvents()).findLast(e=>e.command==="project_hub_plan_create"&&e.projectId===terminal.id);
    assert(call);
    assert.notEqual(call.requestId,terminal.token);
    const next=sqlState(terminal.id);
    assert.equal(next.plans.length,2);
    assert.equal(next.receipts.length,2);
    assert(next.receipts.some(row=>row.id===original.receipts[0].id));
    await shot("restart-terminal-fresh-create");
    return {newId:call.requestId,oldReceiptPreserved:true};
  });
  await step("restart-unsent-retry-uses-exact-same-id-only-after-confirmation",async()=>{
    await select(unsent);
    await button(box(),"继续上次创建").waitFor();
    assert.deepEqual(sqlState(unsent.id),unsent.init);
    assert(!(await faultEvents()).some(e=>e.command==="project_hub_plan_create"&&e.projectId===unsent.id));
    await shot("restart-unsent-waiting-for-confirmation");
    await submit({retry:true});
    await box().getByText("已创建并激活计划",{exact:true}).waitFor();
    const calls=(await faultEvents()).filter(e=>e.command==="project_hub_plan_create"&&e.projectId===unsent.id);
    assert.equal(calls.length,1);
    assert.equal(calls[0].requestId,unsent.token);
    assert.equal(await pending(unsent.id),null);
    const db=sqlState(unsent.id);
    assert.equal(db.plans.length,2);
    assert.equal(db.receipts.length,1);
    assert.equal(db.project.revision,unsent.init.project.revision+1);
    assert.equal((await available(unsent.id)).length,2);
    await shot("restart-unsent-same-id-confirmed");
    return db;
  });
  await step("source-and-debug-unchanged-during-acceptance",async()=>{
    assert.deepEqual(source(),sourceBefore);
    assert.equal(sha(fs.readFileSync(exe)),exeSha);
    assert.equal(pageErrors.length,0);
  });
} catch(error) {
  log("FAIL",String(error?.stack ?? error));
  if(workspace) await shot("failure").catch(()=>{});
  else if(main) await main.screenshot({path:path.join(reportDir,"startup-failure.png"),timeout:5000}).catch(()=>{});
  if(!steps.some(s=>s.status==="FAIL")) steps.push({name:"native-startup-or-fixtures",status:"FAIL",error:String(error?.stack ?? error)});
  process.exitCode=1;
} finally {
  await shutdown().catch(error=>{
    log("FAIL shutdown",String(error));
    steps.push({name:"isolation-shutdown",status:"FAIL",error:String(error)});
    process.exitCode=1;
  });
  results();
  fs.closeSync(nativeLog);
  log("FINISHED",reportDir,"exit",process.exitCode ?? 0);
}
