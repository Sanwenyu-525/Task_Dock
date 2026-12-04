import assert from "node:assert/strict";
import {spawn, execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {chromium} from "playwright";

assert.equal(process.platform,"win32");
const exe=path.resolve(process.env.FW_NATIVE_EXE ?? "");
const pinned=process.env.FW_NATIVE_SHA256;
assert(pinned && /^[a-f0-9]{64}$/i.test(pinned) && exe.endsWith(".exe"),"Set FW_NATIVE_EXE and FW_NATIVE_SHA256");
const checksum=async file=>{
  const h=createHash("sha256");
  for await(const bytes of fs.createReadStream(file)) h.update(bytes);
  return h.digest("hex");
};
const exeSha256=await checksum(exe);
assert.equal(exeSha256,pinned.toLowerCase());
const repo=process.cwd();
const out=path.resolve(process.env.FW_NATIVE_OUT_DIR ?? "docs/component-library/evidence-v32");
const evidence=path.join(out,"native-"+Date.now());
const scratchBase=path.resolve("tmp");
fs.mkdirSync(scratchBase,{recursive:true}); fs.mkdirSync(evidence,{recursive:true});
const scratch=fs.mkdtempSync(path.join(scratchBase,"td-ui-alignment-"));
const data=path.join(scratch,'data'), profile=path.join(scratch,'webview');
for(const dir of [data,profile]) fs.mkdirSync(dir);
const sourceList=["src/workbench/NovelManuscriptPanel.tsx","src/workbench/creative/novel/manuscript.css","src/workbench/manuscriptEditor.css","src/workbench/workspaceSplit.css","src/workbench/WorkspaceNavigation.tsx","src/workbench/immersiveWorkspace.css","src/styles-ui/chrome.css"];
const fingerprint=async()=>Object.fromEntries(await Promise.all(sourceList.map(async f=>[f,await checksum(f)])));
const report={head:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),exeSha256,source:await fingerprint(),
 startedAt:new Date().toISOString(),steps:[],screenshots:[],pageErrors:[]};
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
let child,browser,page,logger,step="startup";
const until=async (fn, label, duration=30000)=>{
  const end=Date.now()+duration; let last;
  do {
    if(child?.exitCode!==null && child?.exitCode!==undefined) throw Error("native application exited: "+child.exitCode);
    try{const found=await fn(); if(found) return found;}catch(e){last=e;}
    await pause(130);
  }while(Date.now()<end);
  throw Error("Timed out: "+label+(last?" ("+last+")":""));
};
const record=async(name,fn)=>{
  step=name;
  const detail=await fn();
  report.steps.push({name,result:"PASS",detail}); console.log("PASS",name);
};
const shot=async(name)=>{await page.screenshot({path:path.join(evidence,name+".png"),timeout:7000,animations:"disabled"});report.screenshots.push(name+".png");};
const button=(where,name)=>where.getByRole("button",{name,exact:true});
try {
  const port=await new Promise((ok,fail)=>{const s=net.createServer();s.on("error",fail);s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>ok(p));});});
  const cdp="http://127.0.0.1:"+port;
  const nativeLog=path.join(scratch,"tauri.log");
  logger=fs.openSync(nativeLog,"a");
  child=spawn(exe,[],{cwd:repo,env:{...process.env,TASK_DOCK_DATA_DIR:data,TASKDOCK_DB_PATH:path.join(data,"task-dock.db"),
   WEBVIEW2_USER_DATA_FOLDER:profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port,
   NO_PROXY:"127.0.0.1,localhost"},windowsHide:true,stdio:["ignore",logger,logger]});
  child.on("error",e=>report.launchError=String(e));
  await until(async()=>(await fetch(cdp+"/json/list",{signal:AbortSignal.timeout(1200)})).ok,"WebView CDP",60000);
  browser=await chromium.connectOverCDP(cdp);
  const byLabel=async(label)=>{
    for(const p of browser.contexts().flatMap(c=>c.pages())) {
      if(await p.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label).catch(()=>null)===label)return p;
    }
  };
  const main=await until(()=>byLabel("main"),"main",60000);
  await until(()=>fs.readFileSync(nativeLog,"utf8").includes("窗口辅助模块初始化完成"),"native setup log",60000);
  const skip=button(main,"跳过引导");
  if(await skip.isVisible().catch(()=>false))await skip.click({timeout:5000}).catch(()=>{});
  if(!await byLabel("workspace")){
    const open=button(main,"工作空间").first();
    if(await open.isVisible().catch(()=>false))await open.click({timeout:6000}).catch(()=>{});
    if(!await byLabel("workspace"))void main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("open_project_workspace_window",{projectId:null,requestId:70104})).catch(()=>{});
  }
  page=await until(()=>byLabel("workspace"),"workspace",60000);
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>report.pageErrors.push(String(e)));
  await page.setViewportSize({width:1250,height:800});
  await page.locator(".wb-topbar").first().waitFor({timeout:30000});
  assert.equal(new URL(page.url()).port,"1420","must use current Vite Dev UI");
  const route=async(tab,n)=>{void main.evaluate(({tab,n})=>window.__TAURI_INTERNALS__.invoke("workbench_open_window",{target:{tab},requestId:n,projectId:null}),{tab,n}).catch(()=>{});};






  await page.setViewportSize({width:1536,height:900});
  const fixture=await page.evaluate(async()=>{
    const call=window.__TAURI_INTERNALS__.invoke;
    const {project}=await call("workspace_project_save",{id:null,name:"正文视觉精修验收",kind:"novel",rootPath:null,devProjectId:null,note:null});
    const projectId=project.id;
    const {volume}=await call("novel_volume_save",{id:null,projectId,title:"第一卷 · 归潮",sortOrder:0});
    const {chapter}=await call("novel_chapter_save",{id:null,projectId,volumeId:volume.id,title:"潮声入夜",sortOrder:0});
    await call("novel_chapter_save",{id:null,projectId,volumeId:volume.id,title:"空章节",sortOrder:1});
    const content=["夜色落进渡口，风把远处灯火吹成一条银线。林青在石阶前停了停，等潮水把最后一串脚印抹平。","门内有人轻咳。她压低斗笠，伸手推开那扇多年未动的木门。","灯影后铺着一张泛黄的旧地图，纸上的渡河线恰好穿过今晚的月光。"].join("\n\n");
    await call("novel_chapter_save_content",{id:chapter.id,content});
    await call("workspace_instance_save",{projectId,activeModule:"manuscript",layoutJson:null});
    await call("workspace_set_active_project",{projectId});
    return {projectId,id:chapter.id,content};
  });
  // Replace one module response only in this isolated Dev WebView.
  await page.route(/\/src\/lib\/errors\.ts(?:\?|$)/,async route=>{
    const response=await route.fetch(), mod=await response.text();
    const before=/const result = await tauriInvoke\(command, args\);/;
    assert(before.test(mod),"fault fixture could not locate real IPC invocation");
    const hook='if (command === "novel_chapter_save_content" && globalThis.__msxFailOnce) { globalThis.__msxFailOnce = false; await new Promise(r => setTimeout(r, 2200)); throw new Error("验收故障注入：模拟保存失败"); }\n';
    await route.fulfill({response,body:mod.replace(before,hook+"$&")});
  });
  await page.reload();
  await page.locator(".wb-topbar").first().waitFor();
  void main.evaluate(projectId=>window.__TAURI_INTERNALS__.invoke("workbench_open_window",{target:{tab:"workspace"},projectId,requestId:85241}),fixture.projectId).catch(()=>{});
  const editor=page.locator(".novel-msx-root .manuscript-editor");
  if(!(await editor.isVisible())) await page.getByRole("button",{name:"打开正文",exact:true}).click({timeout:12000});
  await editor.waitFor({timeout:25000});
  const text=editor.locator(".manuscript-textarea");
  if(!(await text.isVisible())) await page.getByRole("button",{name:/潮声入夜/}).first().click();
  await text.waitFor();
  const mode=page.locator(".wb-mode-btn");
  const baseline=process.env.MSX_BASELINE==="1";
  const sizes=baseline?[[1536,900],[560,720]]:[[1536,900],[1450,1024],[1280,800],[1024,768],[820,720],[760,720],[560,720]];
  async function geometry(){
    return await editor.evaluate(e=>{
      const k=s=>e.querySelector(s);
      function m(el){const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,bottom:r.bottom,sw:el.scrollWidth,cw:el.clientWidth};}
      const t=k(".manuscript-textarea"),head=k(".manuscript-editor-head"),foot=k(".novel-msx-footer"), frame=e.closest(".manuscript-workbench-frame"), style=getComputedStyle(t);
      const buttons=[...head.querySelectorAll('button')].filter(b=>b.getBoundingClientRect().width>0).map(m);
      return {editor:m(e),head:m(head),body:m(t),footer:m(foot),buttons,pad:style.paddingInlineStart,focus:style.boxShadow,border:getComputedStyle(e).borderInlineStartColor,frameLayout:frame.dataset.inspectorLayout,inner:innerWidth,scroll:document.documentElement.scrollWidth};
    });
  }

  await record("普通三栏：资料停靠、目录头部与页签操作",async()=>{
    const context=page.getByRole("button",{name:"显示或隐藏上下文栏",exact:true});
    if(await context.getAttribute("aria-pressed")==="true") await context.click();
    await page.setViewportSize({width:1536,height:900});
    await page.waitForFunction(()=>document.querySelector(".manuscript-workbench-frame")?.dataset.inspectorLayout==="docked");
    const toggle=editor.getByRole("button",{name:"本章资料",exact:true});
    if(await toggle.getAttribute("aria-expanded")!=="true") await toggle.click();
    const sidebar=page.locator(".manuscript-inspector:not([hidden])");
    await sidebar.waitFor();
    await page.mouse.move(213,65);
    await shot("ordinary-docked-light");
    await page.evaluate(()=>document.documentElement.dataset.theme="dark");
    await shot("ordinary-docked-dark");
    await page.evaluate(()=>document.documentElement.dataset.theme="light");
    const tabs=sidebar.getByRole("tab");
    await tabs.first().focus(); await page.keyboard.press("ArrowRight");
    assert.equal(await tabs.nth(1).getAttribute("aria-selected"),"true");
    await page.getByRole("button",{name:"收起卷章目录",exact:true}).click();
    const rail=page.getByRole("button",{name:"展开卷章目录",exact:true});
    await rail.waitFor();
    await rail.click();
    const g=await geometry(); assert(g.editor.w>=519.5,JSON.stringify(g)); return g;
  });
  await record("窄窗：抽屉不遮住底部，控件能滚到并操作",async()=>{
    await page.setViewportSize({width:560,height:720});
    await page.waitForFunction(()=>document.querySelector(".manuscript-workbench-frame")?.dataset.inspectorLayout==="drawer");
    const toggle=editor.getByRole("button",{name:"本章资料",exact:true});
    if(await toggle.getAttribute("aria-expanded")==="true"){
      await page.keyboard.press("Escape");
      if(await toggle.getAttribute("aria-expanded")==="true") await page.locator(".manuscript-inspector-drawer-head button").click();
    }
    await toggle.click();
    const drawer=page.locator(".manuscript-inspector[data-drawer=true]:not([hidden])");
    await drawer.waitFor();
    const rect=await drawer.boundingBox(); const g=await geometry();
    assert(rect.y>=g.head.bottom-1&&rect.y+rect.height<=g.footer.y+1,JSON.stringify({rect,g}));
    await shot("narrow-drawer");
    await page.locator(".manuscript-inspector-drawer-head button").click();
    const wide=editor.getByRole("button",{name:"宽屏",exact:true});
    await wide.click(); assert.equal(await wide.getAttribute("aria-pressed"),"true");
    await editor.getByRole("button",{name:"舒适",exact:true}).click();
    return {rect,footer:g.footer};
  });
  await record("保存中、失败保留草稿、重试真实落盘",async()=>{
    await page.setViewportSize({width:1536,height:900});
    await page.evaluate(()=>globalThis.__msxFailOnce=true);
    await text.press("End"); await page.keyboard.insertText("隔离故障恢复验收。");
    const pill=page.locator(".novel-msx-pill");
    await page.locator('.novel-msx-pill[data-tone="saving"]').waitFor({timeout:7000});
    await shot("saving");
    await page.locator('.novel-msx-pill[data-tone="error"]').waitFor({timeout:10000});
    assert((await text.inputValue()).includes("隔离故障恢复验收。"));
    await shot("save-failed");
    await editor.getByRole("button",{name:"重试保存",exact:true}).click();
    await page.locator('.novel-msx-pill[data-tone="saved"]').waitFor();
    const saved=await page.evaluate(id=>window.__TAURI_INTERNALS__.invoke("novel_chapter_get",{id}),fixture.id);
    assert(JSON.stringify(saved).includes("隔离故障恢复验收。"));
    return {failureThenRetry:true};
  });
  await record("归档后只读",async()=>{
    await page.evaluate(projectId=>window.__TAURI_INTERNALS__.invoke("workspace_project_set_status",{id:projectId,status:"archived"}),fixture.projectId);
    await page.reload();
    const open=page.getByRole("button",{name:"打开正文",exact:true});
    if(!(await editor.isVisible())) {
      await page.locator(".wb-topbar").first().waitFor();
      if(!(await editor.isVisible()) && await open.isVisible()) await open.click();
    }
    await text.waitFor();
    assert(await text.evaluate(e=>e.readOnly));
    await shot("archived-readonly");
  });
}catch(error){
  console.error(error);
  report.steps.push({name:step,result:"FAIL",error:String(error?.stack ?? error)});
  if(page && !await page.locator(".vault-onboarding").isVisible().catch(()=>false))await shot("failure").catch(()=>{});
  process.exitCode=1;
}finally{
  await browser?.close().catch(()=>{});
  child?.kill();
  if(logger!==undefined)fs.closeSync(logger);
  report.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(evidence,"results.json"),JSON.stringify(report,null,2)+"\n");
  console.log("evidence",evidence);
}

