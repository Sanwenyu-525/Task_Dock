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
const sourceList=["src/workbench/creative/novel/ReviewPanel.tsx","src/workbench/creative/novel/reviewPanel.css","src/workbench/workspaceSplit.css","src/workbench/WorkspaceNavigation.tsx","src/workbench/immersiveWorkspace.css","src/styles-ui/chrome.css"];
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






  await page.setViewportSize({width:1550,height:900});
  await route("settings",85121);
  const settingsGroup=page.locator(".expandable-side-nav-group:not([hidden])").first();
  await settingsGroup.waitFor();
  const settingsGap=await settingsGroup.evaluate(nav=>{
    const item=nav.querySelector(".expandable-side-nav-item");
    const range=document.createRange(); range.selectNodeContents(item);
    const rule=getComputedStyle(nav,"::before");
    return range.getBoundingClientRect().left-nav.getBoundingClientRect().left-parseFloat(rule.left)-parseFloat(rule.width)/2;
  });
  await shot("settings-baseline");
  await page.setViewportSize({width:1389,height:1000});
  const projectId=await page.evaluate(async()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke;
    const {project}=await invoke("workspace_project_save",{id:null,name:"小说排版验收",kind:"novel",rootPath:null,devProjectId:null,note:null});
    await invoke("workspace_instance_save",{projectId:project.id,activeModule:"review",layoutJson:null});
    await invoke("workspace_set_active_project",{projectId:project.id});
    return project.id;
  });
  await page.reload();
  await page.locator(".wb-topbar").first().waitFor();
  void main.evaluate(projectId=>window.__TAURI_INTERNALS__.invoke("workbench_open_window",{target:{tab:"workspace"},projectId,requestId:85122}),projectId).catch(()=>{});
  await page.locator(".wb-mode-btn").waitFor();
  if(await page.locator(".wb-mode-btn").getAttribute("aria-pressed")!=="true") await page.locator(".wb-mode-btn").click();
  const revision=page.locator('[data-nav-group="revision"]');
  await revision.waitFor();
  if(await revision.getAttribute("aria-expanded")!=="true") await revision.click();
  const frame=page.locator('[data-workspace-split="novel-review"]');
  if(!await frame.isVisible()) await page.locator(".ws-nav-sub").getByText("修订与审校",{exact:true}).click();
  await frame.waitFor();
  const measure=()=>frame.evaluate(el=>{
    const select=s=>el.querySelector(s);
    const rect=s=>{const {left,top,right,bottom,width,height}=select(s).getBoundingClientRect();return {left,top,right,bottom,width,height};};
    const style=s=>getComputedStyle(select(s));
    const split=style(".workspace-split"), side=style(".workspace-split__sidebar");
    return {rounds:rect(".novel-rv-rounds"),issues:rect(".novel-rv-issues"),detail:rect(".novel-rv-detail"),frameWidth:el.clientWidth,scrollWidth:el.scrollWidth,
      border:split.borderLeftWidth,bg:split.backgroundColor,padding:side.padding,sideBg:side.backgroundColor};
  });
  await record("宽窗同顶线、16px 间距、无外层嵌套",async()=>{
    const m=await measure();
    assert(Math.abs(m.rounds.top-m.issues.top)<0.75, JSON.stringify(m));
    assert(Math.abs(m.issues.left-m.rounds.right-16)<0.75,JSON.stringify(m));
    assert(Math.abs(m.detail.top-m.issues.bottom-16)<0.75,JSON.stringify(m));
    assert(Math.abs(m.detail.left-m.issues.left)<0.75&&Math.abs(m.detail.right-m.issues.right)<0.75,JSON.stringify(m));
    assert.equal(m.border,"0px");assert.equal(m.padding,"0px");
    assert.equal(m.bg,"rgba(0, 0, 0, 0)");assert.equal(m.sideBg,"rgba(0, 0, 0, 0)");
    assert(m.detail.height<250,JSON.stringify(m));
    await shot("review-wide");return m;
  });
  await record("展开组竖线和一级图标中心对齐",async()=>{
    const g=await revision.evaluate(button=>{
      const nav=button.parentElement.querySelector(".ws-nav-sub");
      const icon=button.querySelector(".ws-nav-icon").getBoundingClientRect();
      const rule=getComputedStyle(nav,"::before");
      const item=nav.querySelector(".section-nav-icon").getBoundingClientRect();
      const navRect=nav.getBoundingClientRect();
      return {leaf:item.left,icon:icon.left+icon.width/2,line:navRect.left+parseFloat(rule.left)+parseFloat(rule.width)/2,content:rule.content,display:rule.display,color:rule.backgroundColor,children:nav.querySelectorAll(".section-nav-item").length};
    });
    assert(g.content!=="none"&&g.display!=="none"&&g.children===3&&Math.abs(g.icon-g.line)<0.65,JSON.stringify(g));
    const gap=g.leaf-g.line;
    assert(Math.abs(gap-settingsGap)<0.65,JSON.stringify({gap,settingsGap,g}));
    return {...g,gap,settingsGap};
  });
  await record("窄窗纵排等宽、间距一致、不横溢",async()=>{
    await page.setViewportSize({width:750,height:1000});
    const m=await measure();
    assert(m.issues.top>=m.rounds.bottom+15&&Math.abs(m.issues.left-m.rounds.left)<1&&Math.abs(m.issues.right-m.rounds.right)<1,JSON.stringify(m));
    assert(m.scrollWidth<=m.frameWidth+1,JSON.stringify(m));
    assert(Math.abs(m.detail.top-m.issues.bottom-16)<0.75,JSON.stringify(m));
    await shot("review-narrow");
    return m;
  });
  await record("矮窗可滚动到问题详情底部",async()=>{
    await page.setViewportSize({width:750,height:650});
    const grid=frame.locator(".workspace-split");
    const before=await grid.evaluate(g=>({client:g.clientHeight,scroll:g.scrollHeight}));
    assert(before.scroll>before.client,JSON.stringify(before));
    const detail=frame.locator(".novel-rv-detail");
    await detail.scrollIntoViewIfNeeded();
    const bottom=await grid.evaluate(g=>({scrollTop:g.scrollTop,visibleBottom:g.getBoundingClientRect().bottom,detailBottom:g.querySelector(".novel-rv-detail").getBoundingClientRect().bottom}));
    assert(bottom.scrollTop>0&&bottom.detailBottom<=bottom.visibleBottom+1,JSON.stringify(bottom));
    await shot("review-short-scroll");
    return {before,bottom};
  });
  await record("新建轮次仍正常",async()=>{
    await button(page,"新建轮次").click();
    await page.getByRole("heading",{name:"新建审校轮次",exact:true}).waitFor();
    assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));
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

