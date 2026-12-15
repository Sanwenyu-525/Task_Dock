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
  // ── 补充验收：资料面板层级 + 纸面几何 + 目录权重 ──────────────────────
  const frame=page.locator(".manuscript-workbench-frame");
  const box=async sel=>page.locator(sel).first().evaluate(e=>{const r=e.getBoundingClientRect();return {x:+r.x.toFixed(1),y:+r.y.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1),right:+r.right.toFixed(1)};});
  const probe=async()=>({
    frame:await box(".manuscript-workbench-frame"),
    workbench:await box(".manuscript-workbench"),
    editor:await box(".manuscript-editor"),
    inspector:await page.locator(".manuscript-inspector").first().isVisible().catch(()=>false)?await box(".manuscript-inspector"):null,
    tree:await box(".manuscript-tree"),
    body:await box(".manuscript-textarea"),
  });
  const toggle=page.getByRole("button",{name:/本章资料/}).first();

  await page.evaluate(()=>document.documentElement.dataset.theme="light");
  await page.setViewportSize({width:1536,height:900});
  await page.waitForFunction(()=>innerWidth===1536);
  await pause(300);

  // 1) 普通模式：打开资料栏，验证停靠算术与资料面板层级
  if(!(await page.locator(".manuscript-inspector").first().isVisible().catch(()=>false))) await toggle.click();
  await page.locator(".chapter-context").first().waitFor({timeout:8000});
  await pause(400);
  await record("inspector-open-ordinary-1536",async()=>{
    const g=await probe();
    // 外壳通用上下文栏隐藏后工作帧变宽（1536 下 W≈1006.8，E>820.5），资料栏由抽屉转为停靠：
    // 正文右缘 + 分隔条 6px + 资料栏宽 = 工作帧右缘，且资料栏占位、不覆盖正文。
    assert(g.inspector,"1536 普通模式资料栏应可见: "+JSON.stringify(g));
    assert(Math.abs(g.editor.right+6+g.inspector.w-g.workbench.right)<1.5,"停靠算术不成立: "+JSON.stringify(g));
    assert(g.editor.right<=g.inspector.x+0.5,"资料栏不得覆盖正文: "+JSON.stringify(g));
    assert(g.inspector.w>=260&&g.inspector.w<=380,"资料栏宽度超出 260–380 允许区间: "+JSON.stringify(g));
    await shot("01-普通模式-资料栏打开-1536");
    return g;
  });

  // 2) 目录头部权重与当前章选中态：单独截目录
  await record("tree-hierarchy-1536",async()=>{
    await page.locator(".manuscript-tree").first().screenshot({path:path.join(evidence,"02-目录-头部与选中态.png"),timeout:7000});
    const cls=await page.locator(".manuscript-new-volume").first().getAttribute("class");
    assert(!cls.includes("ws-btn-primary"),"新建卷仍应是次级按钮: "+cls);
    const active=await page.locator(".manuscript-chapter.is-active").first().evaluate(e=>{
      const cs=getComputedStyle(e); const t=e.querySelector(".manuscript-chapter-title");
      return {bg:cs.backgroundColor,border:cs.borderTopWidth,borderColor:cs.borderTopColor,titleWeight:getComputedStyle(t).fontWeight};
    });
    // 选中态不得画出可见边框（保留 1px transparent 占位以免布局位移），也不得恢复左侧竖条。
    assert(active.borderColor==="rgba(0, 0, 0, 0)","选中态不得有可见边框: "+JSON.stringify(active));
    assert(active.titleWeight==="650","当前章标题字重未提升: "+JSON.stringify(active));
    return {newVolumeClass:cls,active};
  });

  // 3) 资料面板：分类页签选中态 + 其他设定层级
  await record("context-hierarchy",async()=>{
    await page.locator(".chapter-context").first().screenshot({path:path.join(evidence,"03-本章资料-层级.png"),timeout:7000});
    const info=await page.evaluate(()=>{
      const tab=document.querySelector('.chapter-context-tab[aria-selected="true"]');
      const other=document.querySelector(".chapter-context-collapse");
      const h4=document.querySelector(".chapter-context-group-head h4");
      const counts=document.querySelector(".chapter-context-counts");
      const cs=e=>e?getComputedStyle(e):null;
      return {
        tab:{bg:cs(tab).backgroundColor,shadow:cs(tab).boxShadow,weight:cs(tab).fontWeight,color:cs(tab).color},
        other:{size:cs(other).fontSize,weight:cs(other).fontWeight,color:cs(other).color},
        group:{size:cs(h4).fontSize,weight:cs(h4).fontWeight,color:cs(h4).color},
        countsFirst:cs(counts.firstElementChild).color,
      };
    });
    // 其他设定必须比人物/地点低一级：字号更小、颜色更淡。
    assert(parseFloat(info.other.size)<parseFloat(info.group.size),"其他设定字号未降级: "+JSON.stringify(info));
    assert(info.tab.shadow!=="none","页签选中态缺少内描边: "+JSON.stringify(info));
    return info;
  });

  // 4) 专注模式：资料栏收起、正文占满工作帧（目录折叠轨 R=48px）
  if((await mode.getAttribute("aria-pressed"))!=="true") await mode.click();
  await page.waitForFunction(()=>innerWidth===1536);
  await pause(500);
  await record("focus-editor-fullwidth-1536",async()=>{
    const g=await probe();
    // 沉浸写作态资料栏收起：正文右缘贴齐工作帧右缘，仅目录折叠轨占 48px。
    // 上一版此处用 if(g.inspector) 包裹，资料栏收起时断言空过却仍记 PASS，已改为明确断言。
    assert(g.inspector===null,"专注模式资料栏应收起: "+JSON.stringify(g));
    assert(Math.abs(g.editor.right-g.workbench.right)<1.5,"正文右缘应贴齐工作帧右缘: "+JSON.stringify(g));
    assert(Math.abs(g.workbench.w-g.editor.w-48)<1.5,"目录折叠轨应占 48px: "+JSON.stringify(g));
    await shot("04-专注模式-正文占满-1536");
    return g;
  });

  // 5) 暗色资料面板
  await page.evaluate(()=>document.documentElement.dataset.theme="dark");
  await pause(300);
  await record("dark-inspector",async()=>{
    await shot("05-暗色-资料栏");
    return null;
  });
  assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));
}catch(error){
  console.error(error);
  report.steps.push({name:step,result:"FAIL",error:String(error?.stack ?? error)});
  if(page)await shot("failure").catch(()=>{});
  process.exitCode=1;
}finally{
  await browser?.close().catch(()=>{});
  child?.kill();
  if(logger!==undefined)fs.closeSync(logger);
  report.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(evidence,"results.json"),JSON.stringify(report,null,2)+"\n");
  console.log("evidence",evidence);
}
