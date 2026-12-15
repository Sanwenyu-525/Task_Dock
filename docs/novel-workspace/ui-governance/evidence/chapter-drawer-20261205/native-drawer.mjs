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
const sourceList=["src/workbench/NovelManuscriptPanel.tsx","src/workbench/creative/novel/ChapterContextPanel.tsx","src/workbench/creative/novel/manuscript.css","src/workbench/manuscriptEditor.css","src/workbench/workspaceSplit.css","src/workbench/WorkspaceNavigation.tsx","src/workbench/immersiveWorkspace.css","src/styles-ui/chrome.css"];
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
    const content=["夜色落进渡口，风把远处灯火吹成一条银线。林青在石阶前停了停，等潮水把最后一串脚印抹平。","门内有人轻咳。她压低斗笠，伸手推开那扇多年未动的木门。","灯影后铺着一张泛黄的旧地图，纸上的渡河线恰好穿过今晚的月光。"].join("\n\n").repeat(16);
    await call("novel_chapter_save_content",{id:chapter.id,content});
    await call("workspace_instance_save",{projectId,activeModule:"manuscript",layoutJson:null});
    await call("workspace_set_active_project",{projectId});
    return {projectId,id:chapter.id,content};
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

  const drawer=page.locator("#manuscript-chapter-context"), scrim=page.locator(".manuscript-inspector-scrim");
  const frame=page.locator(".manuscript-workbench-frame");
  const toggle=button(editor,"本章资料");
  const close=()=>button(drawer,"收起本章资料").click();
  const ensureOpen=async()=>{if(await toggle.getAttribute("aria-expanded")!=="true")await toggle.click();};
  const ensureClosed=async()=>{if(await toggle.getAttribute("aria-expanded")==="true")await toggle.click();};
  const box=(loc)=>loc.boundingBox();
  async function insetCheck() {
    const [m,p,e,h,f]=await Promise.all([box(scrim),box(drawer),box(editor),box(editor.locator(".manuscript-editor-head")),box(editor.locator(".novel-msx-footer"))]);
    assert(m && p && e && h && f);
    assert(Math.abs(m.x-e.x)<=1.5,"scrim cannot cover the directory rail");
    assert(m.y+1>=h.y+h.height,"scrim cannot cover toolbar");
    assert(m.y+m.height<=f.y+1,"scrim cannot cover footer");
    assert(p.x>=e.x-1 && p.width<=320.5,"drawer stays within its width budget");
    assert.equal(await text.evaluate(e=>e.inert),true);
    assert.equal(await drawer.getAttribute("aria-modal"),null);
    return {scrim:m,drawer:p,editor:e,header:h,footer:f};
  }
  await record("wide-docked-directory-expanded",async()=>{
    await page.setViewportSize({width:1600,height:900});
    await until(async()=>await frame.getAttribute("data-inspector-layout")==="docked","wide dock");
    await ensureOpen();
    assert.equal(await scrim.count(),0);
    assert.equal(await button(drawer,"收起本章资料").count(),0);
    const [e,d]=await Promise.all([box(editor),box(drawer)]);
    assert(e&&d&&e.x+e.width<=d.x+1&&e.width>=520);
    await shot("01-wide-dock");
    return {editor:e,drawer:d};
  });
  await record("wide-folded-directory",async()=>{
    await button(page,"收起卷章目录").click();
    await until(async()=>await button(page,"展开卷章目录").isVisible(),"folded rail");
    await shot("02-wide-rail");
    return {frame:await box(frame)};
  });
  await record("narrow-drawer-during-resize",async()=>{
    await ensureClosed();await ensureOpen(); // explicit open must be retained across the breakpoint
    await page.setViewportSize({width:820,height:720});
    await until(async()=>await frame.getAttribute("data-inspector-layout")==="drawer"&&await scrim.isVisible(),"open drawer after resize");
    await pause(200);
    const detail=await insetCheck();
    assert(await drawer.getByRole("heading",{name:"本章资料"}).evaluate(e=>e===document.activeElement));
    await shot("03-narrow-drawer");
    await drawer.getByRole("tab",{name:/人物/}).click();
    assert(await scrim.isVisible(),"clicking content must not close");
    const m=await box(scrim);
    await page.mouse.click(m.x+8,m.y+Math.min(32,m.height/2));
    await until(async()=>await scrim.count()===0,"scrim click close");
    assert(await toggle.evaluate(e=>e===document.activeElement),"return focus after scrim close");
    assert.equal(await text.evaluate(e=>e.inert),false);
    await shot("04-narrow-closed");
    return detail;
  });
  await record("narrow-draft-selection-scroll-dark",async()=>{
    await page.setViewportSize({width:560,height:720});
    await page.evaluate(()=>document.documentElement.dataset.theme="dark");
    await text.focus();
    await page.keyboard.type("新稿");
    await text.evaluate(e=>{e.setSelectionRange(2,5);e.scrollTop=100;});
    const before=await text.evaluate(e=>({value:e.value,range:[e.selectionStart,e.selectionEnd,e.scrollTop]}));
    await ensureOpen();
    await pause(200);
    await insetCheck();
    await shot("05-560-dark-drawer");
    await page.keyboard.press("Escape");
    await until(async()=>await scrim.count()===0,"Escape close");
    assert(await toggle.evaluate(e=>e===document.activeElement),"return focus after Escape");
    const after=await text.evaluate(e=>({value:e.value,range:[e.selectionStart,e.selectionEnd,e.scrollTop]}));
    assert.deepEqual(after,before);
    await until(async()=>await page.evaluate(async id=>(await window.__TAURI_INTERNALS__.invoke("novel_chapter_get",{id})).chapter.content.includes("新稿"),fixture.id),"autosave persisted",10000);
    return {range:after.range,persisted:true};
  });
  await record("explicit-close-survives-dock-and-mode",async()=>{
    await ensureOpen(); await close();
    await page.setViewportSize({width:1600,height:900});
    await until(async()=>await frame.getAttribute("data-inspector-layout")==="docked","restore dock");
    assert.equal(await toggle.getAttribute("aria-expanded"),"false");
    const mode=page.locator(".wb-mode-btn");
    if(await mode.getAttribute("aria-pressed")!=="true")await mode.click();
    await page.setViewportSize({width:700,height:720});
    await ensureOpen(); await pause(200);
    await insetCheck();
    await shot("06-700-focus-drawer");
    return {frame:await box(frame)};
  });
  await record("extreme-width-reduced-motion",async()=>{
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.setViewportSize({width:420,height:720});
    await ensureOpen();
    const detail=await insetCheck();
    const w=await page.evaluate(()=>({viewport:innerWidth,scroll:document.documentElement.scrollWidth}));
    assert(w.scroll<=w.viewport+1,"page does not overflow in extreme width");
    const motion=await drawer.evaluate(e=>({
      reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      seconds: getComputedStyle(e).transitionDuration.split(",").map(t=>parseFloat(t)),
    }));
    assert(motion.reduced && motion.seconds.every(t=>Number.isFinite(t)&&t<=0.00002),
      "reduced motion is effectively instantaneous (global guard may report 0.01 ms)");
    const title=drawer.getByRole("heading",{name:"本章资料"});
    const actions=drawer.locator(".chapter-context-head-actions");
    const [t,a]=await Promise.all([box(title),box(actions)]);
    assert(t&&a&&t.x+t.width<=a.x+1,"title must not overlap controls");
    const tops=await drawer.getByRole("tab").evaluateAll(rows=>rows.map(e=>e.getBoundingClientRect().top));
    assert(new Set(tops).size>1,"at extreme width categories wrap as whole tabs");
    await shot("07-420-reduced-motion");
    const projectFold=page.locator(".ws-nav-collapse");
    if(await projectFold.getAttribute("aria-expanded")==="true"){
      await projectFold.click();
      await pause(120);
      await insetCheck();
      await shot("08-420-project-rail");
    }
    return {detail,w};
  });
  assert.deepEqual(report.pageErrors,[]);
  report.sourceAfter=await fingerprint();
  assert.deepEqual(report.source,report.sourceAfter,"worktree sources changed during WebView run");
}catch(error){
  console.error(error);
  report.steps.push({name:step,result:"FAIL",error:String(error?.stack ?? error)});
  if(page && !await page.locator(".vault-onboarding").isVisible().catch(()=>false))await shot("failure").catch(()=>{});
  process.exitCode=1;
}finally{
  child?.kill();
  if(logger!==undefined)fs.closeSync(logger);
  report.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(evidence,"results.json"),JSON.stringify(report,null,2)+"\n");
  console.log("evidence",evidence);
}

