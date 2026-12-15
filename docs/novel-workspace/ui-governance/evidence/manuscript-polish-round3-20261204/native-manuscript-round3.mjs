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
      const es=getComputedStyle(e);
      return {editor:m(e),head:m(head),body:m(t),footer:m(foot),buttons,pad:style.paddingInlineStart,focus:style.boxShadow,border:getComputedStyle(e).borderInlineStartColor,editorShadow:es.boxShadow,editorBorder:es.borderTopWidth,editorRadius:es.borderTopLeftRadius,frameLayout:frame.dataset.inspectorLayout,inner:innerWidth,scroll:document.documentElement.scrollWidth};
    });
  }
  for(const theme of ["light","dark"]){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    for(const focus of [false,true]){
      if((await mode.getAttribute("aria-pressed")==="true")!==focus) await mode.click();
      for(const [width,height] of sizes){
        await page.setViewportSize({width,height});
        await page.waitForFunction(w=>innerWidth===w,width);
        await pause(240);
        await record(theme+"-"+(focus?"focus":"ordinary")+"-"+width,async()=>{
          const g=await geometry();
          if(!baseline){
            for(const box of [g.head,g.footer]){
              assert(Math.abs(box.x-g.body.x)<0.65&&Math.abs(box.w-g.body.w)<0.65,JSON.stringify(g));
            }
            assert(g.scroll<=g.inner+1&&g.footer.bottom<=g.editor.bottom+1&&g.body.h>12,JSON.stringify(g));
            assert(g.buttons.every(b=>b.x>=g.head.x-1&&b.x+b.w<=g.head.x+g.head.w+1),JSON.stringify(g));
            assert(g.body.w<=840.65&&g.pad==="0px",JSON.stringify(g));
            // 第三阶段：正文面板不画边框与圆角，纸面连续铺满中间栏。
            assert(g.editorBorder==="0px"&&g.editorRadius==="0px",JSON.stringify(g));
          }
          await shot(theme+"-"+(focus?"focus":"ordinary")+"-"+width);
          return g;
        });
      }
    }
  }
  if(!baseline){
    await page.setViewportSize({width:1536,height:900});
    await page.getByRole("button",{name:"宽屏",exact:true}).click();
    const wide=await geometry();
    assert(Math.abs(wide.head.x-wide.body.x)<0.65&&Math.abs(wide.footer.w-wide.body.w)<0.65&&wide.body.w>840,JSON.stringify(wide));
    await page.getByRole("button",{name:"舒适",exact:true}).click();
    const noFocus=await geometry();
    await text.press("Tab"); await page.keyboard.press("Shift+Tab");
    assert(await text.evaluate(e=>e.matches(":focus-visible")),"keyboard focus did not reach editor");
    const focused=await geometry();
    assert.equal(focused.focus,"none");
    // 第三阶段：焦点只在中间栏起始侧内缘画 2px inset 强调线，不包围纸面。
    assert(focused.editorShadow.includes("inset")&&focused.editorShadow!==noFocus.editorShadow,JSON.stringify({focused:focused.editorShadow,noFocus:noFocus.editorShadow}));
    assert.equal(noFocus.editorShadow,"none",JSON.stringify(noFocus));
    await shot("keyboard-focus");
    await text.press("End"); await text.press("Enter"); await page.keyboard.insertText("本轮隔离编辑验收。");
    await page.waitForFunction(()=>document.querySelector(".novel-msx-pill")?.getAttribute("data-tone")==="saved");
    const saved=await page.evaluate(id=>window.__TAURI_INTERNALS__.invoke("novel_chapter_get",{id}),fixture.id);
    assert(JSON.stringify(saved).includes("本轮隔离编辑验收。"));
    await page.getByRole("button",{name:"下一章",exact:true}).click();
    await page.getByText("这一章还没有正文",{exact:true}).waitFor();
    await shot("empty-chapter");
    assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));
  }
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

