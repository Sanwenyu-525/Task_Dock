import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { chromium } from "playwright";

const dir = path.resolve(process.env.P2_NATIVE_OUT || "tmp/feature-task-p2-20261204");
const expath = path.resolve(process.env.P2_EXE || "tmp/visual-round2-20261204/visual-round2-dev.exe");
const out = path.join(dir, "native-" + new Date().toISOString().replace(/[:.]/g, "-"));
const env = { ...process.env, TASK_DOCK_DATA_DIR: path.join(out, "data"),
  WEBVIEW2_USER_DATA_FOLDER: path.join(out, "webview"), NO_PROXY: "127.0.0.1,localhost" };
fs.mkdirSync(env.TASK_DOCK_DATA_DIR, {recursive:true});
fs.mkdirSync(env.WEBVIEW2_USER_DATA_FOLDER, {recursive:true});
const port = await new Promise((ok,no) => {
  const s = net.createServer(); s.once("error",no); s.listen(0,"127.0.0.1",()=>{ const p=s.address().port; s.close(()=>ok(p)); });
});
env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=" + port;
const fd=fs.openSync(path.join(out,"app.log"),"w");
const binary=spawn(expath,[],{env,windowsHide:true,stdio:["ignore",fd,fd]});
const proof={ head:spawnSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).stdout.trim(),
  executableSha256:createHash("sha256").update(fs.readFileSync(expath)).digest("hex"),
  executable: path.relative(process.cwd(),expath), startedAt:new Date().toISOString(), cases:[], screenshots:[], jsErrors:[] };
let browser,page;
function note(name, data={}) { proof.cases.push({name,...data});console.log("PASS",name,JSON.stringify(data)); }
const wait = (ms) => new Promise((resolve)=>{const id=setTimeout(resolve,ms);id.unref();});
const bounded = (operation, ms) => Promise.race([operation,wait(ms).then(()=>null)]);
async function poll(operation, label, timeout=60000) {
  let error;
  const until = Date.now()+timeout;
  do {try{const value = await operation();if(value)return value;}catch(e){error=e;} await wait(250);} while(Date.now()<until);
  throw new Error("等待超时 "+label+(error?": "+error:""));
}
const invoke=(p,cmd,args={})=>Promise.race([p.evaluate(async({cmd,args})=>{try{return await window.__TAURI_INTERNALS__.invoke(cmd,args)}catch(e){throw new Error(cmd+": "+JSON.stringify(e))}},{cmd,args}),new Promise((_,fail)=>{const id=setTimeout(()=>fail(new Error("IPC timeout "+cmd)),18000);id.unref();})]);
async function shot(name) { const file=name+".png"; await page.screenshot({path:path.join(out,file),animations:"disabled"}); proof.screenshots.push(file); }
const featureTitle="P2 追溯验证功能";
const taskTitle="P2 直接归属 Task";
const planTaskTitle="P2 仅计划归属 Task";
try {
  await poll(async()=> (await (await fetch("http://127.0.0.1:"+port+"/json/list")).json()).some((entry)=>entry.type==="page"),"CDP");
  browser=await chromium.connectOverCDP("http://127.0.0.1:"+port);
  async function byLabel(name) {
    const probe=await Promise.all(browser.contexts().flatMap(c=>c.pages()).map(async(p)=>[p,await bounded(p.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label).catch(()=>null),1500)]));
    return probe.find(([,label])=>label===name)?.[0];
  }
  const main=await poll(()=>byLabel("main"), "main");
  const skip=main.getByRole("button",{name:"跳过引导"});
  if(await skip.isVisible().catch(()=>false)) await skip.click();
  if(!await byLabel("workspace")) void invoke(main,"open_project_workspace_window",{projectId:null,requestId:1}).catch((e)=>console.log(String(e)));
  console.log("waiting workspace", port);
  page=await poll(()=>byLabel("workspace"), "workspace");
  console.log("workspace ready");
  page.on("pageerror",(error)=>proof.jsErrors.push(error.message));
  page.on("framenavigated",(frame)=>{if(frame===page.mainFrame()) console.log("main-frame-navigation",frame.url());});
  page.on("console",(msg)=>{if(msg.type()==="error"||msg.text().includes("[vite]"))console.log("web-console",msg.type(),msg.text());});
  await page.setViewportSize({width:1440,height:950});
  await page.locator(".wb-topbar").first().waitFor({timeout:55000});
  console.log("workbench rendered", page.url());
  const project=await invoke(page,"project_create",{input:{name:"P2 验收项目",kind:"general",clientRequestId:"p2-native",directoryMode:"metadata_only",
    initialPlan:{phases:[{name:"阶段一"}],features:[{title:featureTitle,priority:"P0",phaseIndex:0,acceptance:"只接受当前项目任务"}],
      tasks:[{title:planTaskTitle,phaseIndex:0,priority:2}]}}});
  const root=project.project.id;
  const snapshot=await invoke(page,"project_hub_get_project",{projectId:root});
  assert.ok(snapshot.planId && snapshot.planId!==root);
  const feature=snapshot.features.find((item)=>item.title===featureTitle);
  const planTask=snapshot.tasks.find((item)=>item.title===planTaskTitle);
  assert.ok(feature && planTask);
  const task=await invoke(page,"create_task",{input:{title:taskTitle,priority:2}});
  assert.ok(task.id);
  await invoke(page,"workspace_task_link_add",{projectId:root,taskId:task.id});
  await invoke(page,"workspace_task_unlink",{projectId:root,taskId:planTask.id});
  const direct=await invoke(page,"workspace_task_link_list",{projectId:root});
  assert.ok(!direct.links.some(x=>x.taskId===planTask.id));
  note("原生 IPC 建立独立项目、非同值计划以及仅计划来源任务", { root, plan: snapshot.planId });
  await invoke(page,"workspace_set_active_project",{projectId:root});
  await page.reload({waitUntil:"domcontentloaded"});
  await page.locator(".wb-topbar").first().waitFor({timeout:30000});
  const pmNav=page.getByRole("button",{name:"项目管理",exact:true}).first();
  if(!(await pmNav.isVisible())){
    const wsNav=page.getByRole("button",{name:"工作空间",exact:true}).first();
    if(await wsNav.isVisible()) await wsNav.click();
    if(!(await pmNav.isVisible())) {
      const card=page.getByText(project.project.name,{exact:true}).last();
      if(await card.isVisible()) await card.click();
      else void invoke(main,"open_project_workspace_window",{projectId:root,requestId:400}).catch(e=>console.log(String(e)));
    }
  }
  await pmNav.click({timeout:20000});
  const pm=page.getByRole("region",{name:"项目管理"});
  await pm.getByRole("button",{name:"编辑阶段与功能"}).click();
  await pm.getByRole("tab",{name:"功能列表"}).click();
  await pm.getByText(featureTitle,{exact:true}).first().click();
  const forward=page.getByRole("region",{name:"关联研发任务"});
  await forward.getByText("暂无关联研发任务。").waitFor();
  async function add(title, relation) {
    await forward.getByRole("button",{name:"关联已有任务"}).click();
    const dialog=page.getByRole("dialog",{name:"关联已有研发任务"});
    await dialog.getByRole("combobox",{name:"选择项目任务"}).click();
    await page.getByRole("option",{name:title,exact:true}).click();
    await dialog.getByRole("combobox",{name:"选择关系类型"}).click();
    await page.getByRole("option",{name:relation,exact:true}).click();
    await dialog.getByRole("button",{name:"确认关联"}).click();
    await dialog.waitFor({state:"hidden"});
  }
  await add(planTaskTitle,"测试任务");
  await add(planTaskTitle,"测试任务"); // real idempotent update
  await add(planTaskTitle,"支持任务");
  await add(taskTitle,"实现任务");
  const forwardRows=()=>invoke(page,"planning_list_feature_task_links",{workspaceProjectId:root,featureId:feature.id});
  assert.equal((await forwardRows()).length,3);
  await shot("feature-forward-1440");
  await page.setViewportSize({width:520,height:780});
  await forward.scrollIntoViewIfNeeded();
  const fit=await forward.evaluate((element)=>({
    viewport:innerWidth, scopeWidth:element.clientWidth, scopeScroll:element.scrollWidth,
    overflowing:[...element.querySelectorAll("button")].filter((button)=>button.scrollWidth>button.clientWidth+2).length,
  }));
  assert.equal(fit.viewport,520);
  assert.ok(fit.scopeScroll<=fit.scopeWidth+2 && fit.overflowing===0, JSON.stringify(fit));
  await shot("feature-forward-520");
  await page.setViewportSize({width:1440,height:950});
  note("520 CSS px 下任务标题及操作未产生水平裁切",fit);
  note("真实表依次保留三种关系，重复添加无重复行，计划唯一来源任务可选");
  await forward.getByRole("button",{name:"打开任务详情："+taskTitle}).click();
  const reverse=page.locator("[aria-label='关联功能']");
  await reverse.getByRole("button",{name:"打开功能详情："+featureTitle}).waitFor();
  const rows=await invoke(page,"planning_list_task_feature_links",{workspaceProjectId:root,taskId:task.id});
  assert.equal(rows[0].project_id,snapshot.planId);assert.equal(rows[0].workspace_project_id,root);
  await shot("task-reverse-1440");
  await reverse.getByRole("button",{name:"打开功能详情："+featureTitle}).click();
  await reverse.waitFor({state:"hidden"});
  await forward.getByRole("button",{name:"打开任务详情："+taskTitle}).waitFor();
  note("Feature → 原任务抽屉 → 同项目的精确 Feature 卡片");
  const linksNav=page.getByRole("button",{name:/^任务关联(?: |$)/}).first();
  await linksNav.click();
  console.log("links nav opened");
  const links=page.getByRole("region",{name:"任务关联"});
  const unlink=()=>links.getByRole("listitem").filter({hasText:taskTitle}).getByRole("button",{name:"解除关联",exact:true});
  await unlink().click();
  await links.getByRole("button",{name:"查看阻塞的关联功能"}).click();
  const blockers=page.getByRole("dialog",{name:"阻塞任务解除的功能关系"});
  await blockers.getByRole("button",{name:"打开功能详情："+featureTitle}).waitFor();
  await shot("blocked-unlink-recovery");
  assert.ok((await forwardRows()).some((row)=>row.task_id===task.id));
  await page.evaluate(async()=>{
    const moduleUrl=performance.getEntriesByType("resource").map(x=>x.name).filter(url=>url.includes("/src/store/useUiStore.ts")).at(-1);
    if(!moduleUrl)return;
    const {useUiStore}=await import(moduleUrl);
    window.p2NavTrace=[];
    let before=null;
    new MutationObserver(()=>{
      const state=[!!document.querySelector(".pm-panel"),!!document.querySelector(".pm-embed"),
        document.querySelector(".planning-view-tab[aria-selected=true]")?.textContent ?? null,
        !!document.querySelector(".feature-task-trace")];
      const mark=JSON.stringify(state);
      if(before!==mark) {before=mark;window.p2NavTrace.push(state);}
    }).observe(document.body,{subtree:true,childList:true,attributes:true});
    useUiStore.subscribe((next,previous)=>{
      if(next.roadmapFocusRequest===previous.roadmapFocusRequest&&next.tab===previous.tab)return;
      window.p2NavTrace.push([next.tab,next.roadmapFocusRequest,!!document.querySelector(".pm-panel"),!!document.querySelector(".pm-embed")]);
    });
  });
  await blockers.getByRole("button",{name:"打开功能详情："+featureTitle}).click();
  await page.waitForTimeout(1700);
  console.log("blocker navigation trace",JSON.stringify(await page.evaluate(()=>window.p2NavTrace)));
  await shot("after-recovery-nav");
  await forward.getByRole("button",{name:"解除"+taskTitle+"的实现任务关系"}).click();
  const confirm=page.getByRole("dialog",{name:"解除指定功能关系"});
  await confirm.getByRole("button",{name:"解除关系"}).click();
  await confirm.waitFor({state:"hidden"});
  await poll(async()=> (await forwardRows()).length===2,"只移除指定关系");
  await linksNav.click();
  await unlink().click();
  await poll(async()=>{
    const value=await invoke(page,"workspace_task_link_list",{projectId:root});
    return !value.links.some(row=>row.taskId===task.id);
  },"用户手动重试解除");
  assert.equal((await forwardRows()).length,2);
  note("删除前阻挡，导航到功能、手动解除单条、返回再次操作，其他关系保留");
  const otherName="P2 第二项目";
  const otherTitle="P2 第二项目精确功能";
  const other=await invoke(page,"project_create",{input:{name:otherName,kind:"general",clientRequestId:"p2-other",directoryMode:"metadata_only",
    initialPlan:{phases:[{name:"阶段二"}],features:[{title:otherTitle,phaseIndex:0}]}}});
  const otherRoot=other.project.id;
  const otherSnapshot=await invoke(page,"project_hub_get_project",{projectId:otherRoot});
  const otherFeature=otherSnapshot.features.find((row)=>row.title===otherTitle);
  await invoke(page,"workspace_task_link_add",{projectId:otherRoot,taskId:task.id});
  await invoke(page,"planning_add_feature_task_link",{workspaceProjectId:otherRoot,featureId:otherFeature.id,taskId:task.id,relation:"supports"});
  await page.locator('[data-nav-entry=tasks] [data-nav-page]').click();
  const taskCard=page.locator(".task-card").filter({hasText:taskTitle});
  await taskCard.getByRole("button",{name:"任务上下文",exact:true}).click();
  const choose=reverse.getByRole("combobox",{name:"选择关联功能项目"});
  await choose.click();
  await page.getByRole("option",{name:otherName,exact:true}).click();
  await reverse.getByRole("button",{name:"打开功能详情："+otherTitle}).click();
  await reverse.waitFor({state:"hidden"});
  await forward.getByRole("button",{name:"打开任务详情："+taskTitle}).waitFor();
  assert.equal(await pm.getByText(otherTitle,{exact:true}).count()>0,true);
  assert.equal(await pm.getByText(featureTitle,{exact:true}).count(),0);
  await shot("task-global-cross-project");
  note("全局任务选择作用域 B，宿主从 A 实际切至 B 的目标 Feature，不带出 A 的关系");
  if (process.env.P2_EXE) {
    await invoke(page,"workspace_project_set_status",{id:root,status:"archived"});
    assert.equal((await forwardRows()).length,2);
    await assert.rejects(()=>invoke(page,"workspace_task_link_add",{projectId:root,taskId:task.id}),/项目已归档/);
    await assert.rejects(()=>invoke(page,"workspace_task_unlink",{projectId:root,taskId:task.id}),/项目已归档/);
    assert.equal((await forwardRows()).length,2);
    note("归档项目关系可读，公共任务关联的新增与解除均拒绝");
  }
  assert.deepEqual(proof.jsErrors,[]);
  proof.status="PASS";
} catch(error) {
  proof.status="FAIL"; proof.message=String(error);console.error(error);
  if(page && !page.isClosed()) await bounded(shot("failure-state").catch(()=>{}),3000);
  process.exitCode=1;
} finally {
  proof.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(out,"evidence.json"),JSON.stringify(proof,null,2));
  console.log("evidence",path.relative(process.cwd(),out));
  binary.kill();
  if(browser) await bounded(browser.close().catch(()=>{}),3000);
  fs.closeSync(fd);
}




