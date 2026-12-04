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
const out=path.resolve(process.env.FW_NATIVE_OUT_DIR ?? "docs/component-library/evidence-v313");
const evidence=path.join(out,"native-"+Date.now());
const scratchBase=path.resolve("tmp");
fs.mkdirSync(scratchBase,{recursive:true}); fs.mkdirSync(evidence,{recursive:true});
const scratch=fs.mkdtempSync(path.join(scratchBase,"td-ui-alignment-"));
const data=path.join(scratch,'data'), profile=path.join(scratch,'webview');
for(const dir of [data,profile]) fs.mkdirSync(dir);
const sourceList=["src/components/component-library/ComponentLibraryPanel.tsx","src/components/component-library/ComponentPreview.tsx","src/components/component-library/CatalogWorkbench.tsx","src/components/component-library/FocusWorkbench.tsx","src/components/component-library/preview/PreviewHost.tsx","src/components/component-library/preview/PreviewStage.tsx","src/components/component-library/styles/preview.css","src/components/component-library/styles/workbench.css","src/components/ui/ExpandableSideNavigation.tsx","src/styles-ui/chrome.css","src/styles-themes.css","src/components/workbench/devWorkbenchPanel.css"];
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



  await route('workbench',71104);
  const devArea=page.locator('.a02-dev-workbench');
  await devArea.waitFor();
  for(const width of [2048,1440,1024,760]){
    await page.setViewportSize({width,height:850});
    await page.waitForFunction(w=>innerWidth===w,width);
    const geometry=await devArea.evaluate(el=>{
      const stack=el.querySelector('.wb-dev-stack');
      const geometryGrid=(root,deck,pair)=>root.clientWidth>=1160?deck:pair;
      const grid=el.querySelector('.wb-dev-grid--primary');
      const cards=[...stack.querySelectorAll('.wb-dev-grid > .wb-card')].map(item=>{const r=item.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};});
      return {width:innerWidth,content:el.clientWidth,left:stack.getBoundingClientRect().left-el.getBoundingClientRect().left,right:el.getBoundingClientRect().right-stack.getBoundingClientRect().right,stack:stack.clientWidth,columns:getComputedStyle(geometryGrid(el,stack,grid)).gridTemplateColumns,cards,scroll:el.scrollWidth};
    });
    assert(Math.abs(geometry.left-geometry.right)<1,JSON.stringify(geometry));
    assert(geometry.cards.length===6,JSON.stringify(geometry));
    if(geometry.content>=1160){assert.equal(geometry.columns.split(" ").length,3);assert(Math.abs(geometry.cards[0].y-geometry.cards[2].y)<1,JSON.stringify(geometry));}
    assert(geometry.cards.every(card=>card.w<=465),JSON.stringify(geometry));
    assert(Math.abs(geometry.cards[0].w-geometry.cards[1].w)<1,JSON.stringify(geometry));
    if(geometry.content>720){
      assert(Math.abs(geometry.cards[0].y-geometry.cards[1].y)<1,JSON.stringify(geometry));
      assert(Math.abs(geometry.cards[0].h-geometry.cards[1].h)<1,JSON.stringify(geometry));
    }else assert(Math.abs(geometry.cards[0].x-geometry.cards[1].x)<1,JSON.stringify(geometry));
    report.steps.push({name:'开发工作台内容卡 '+width,result:'PASS',detail:geometry});await shot('dev-card-size-'+width);
  }

  const bulkResult=[];
  for(const width of [1440,600]){
    await page.setViewportSize({width,height:850});
    let n=71400+width;
    for(const [name,sel] of [['help','.help-panel'],['widgets','.widgets-page'],['workflows','.workflows-panel'],['resource','.resource-page']]){
      await route(name,n++);
      try{
        const p=page.locator('.wb-route:visible '+sel).first(); await p.waitFor({timeout:5500});
        const sample=await p.evaluate((el,name)=>{
          const root=el.closest('.tab-content'), st=getComputedStyle(root);
          const inner=name==='resource'? el.querySelector('.workspace-split-frame'):el;
          const rt=getComputedStyle(inner);
          const rem=st.getPropertyValue('--layout-page-gutter-remainder').trim();
          return {width:innerWidth,owner:root.clientWidth,margin:rt.marginInlineStart,
            start:st.paddingInlineStart,end:st.paddingInlineEnd,gutter:st.getPropertyValue('--layout-page-gutter').trim(),
            adjustment:name==='resource'?rt.marginInlineStart:rt.paddingInlineStart,
            rightAdjustment:name==='resource'?rt.marginInlineEnd:rt.paddingInlineEnd,
            remainder:rem};
        },name);
        assert(sample.remainder.length>0,JSON.stringify(sample));
        assert.equal(sample.start,sample.end,JSON.stringify(sample));
        assert.equal(sample.adjustment,sample.rightAdjustment,JSON.stringify(sample));
        bulkResult.push({name,width,...sample});await shot('batch-'+width+'-'+name);
      }catch(error){bulkResult.push({name,width,error:String(error)});}
    }
  }
  report.steps.push({name:'普通页面内边距批量回归',result:bulkResult.some(r=>r.error)?'FAIL':'PASS',detail:bulkResult});
  await page.setViewportSize({width:1750,height:850});

  const railResult=await (async()=>{
    await route('settings',71319);
    const rail=page.locator('.expandable-side-nav');
    await rail.waitFor();
    const branch=rail.locator('.expandable-side-nav-branch').filter({has:page.locator('button[aria-expanded=true]')}).first();
    const trigger=branch.locator('.expandable-side-nav-category');
    const group=branch.locator('.expandable-side-nav-group');
    const measure=await branch.evaluate(el=>{
      const icon=el.querySelector('.expandable-side-nav-icon').getBoundingClientRect();
      const group=el.querySelector('.expandable-side-nav-group');
      return {iconX:icon.left+icon.width/2,railX:group.getBoundingClientRect().left+parseFloat(getComputedStyle(group).borderLeftWidth)/2};
    });
    assert(Math.abs(measure.iconX-measure.railX)<=0.6,JSON.stringify(measure));
    await trigger.click(); await group.waitFor({state:'hidden'});
    await trigger.focus(); await trigger.press('Enter'); await group.waitFor();
    await shot('settings-expandable-rail');return measure;
  })().catch(error=>({error:String(error)}));
  report.steps.push({name:'可展开左栏：图标与竖线中心、键盘操作',result:railResult.error?'FAIL':'PASS',detail:railResult});

  await page.setViewportSize({width:1650,height:850});
  await route('workflows',74221);
  const emptyRun=page.locator('.workflows-panel .wf-current-empty');
  await emptyRun.waitFor();
  const alignment=await emptyRun.evaluate(el=>{
    const center=r=>(r.left+r.right)/2;
    const card=el.closest('.wf-current').getBoundingClientRect();
    return {textAlign:getComputedStyle(el).textAlign,
      titleDelta:center(el.querySelector('.empty-title').getBoundingClientRect())-center(card),
      buttonDelta:center(el.querySelector('button').getBoundingClientRect())-center(card)};
  });
  assert.equal(alignment.textAlign,'center');assert(Math.abs(alignment.titleDelta)<1&&Math.abs(alignment.buttonDelta)<1,JSON.stringify(alignment));
  await shot('workflows-centered-empty-action');
  await emptyRun.getByRole('button',{name:'从模板创建',exact:true}).click();
  await page.locator('.wf-editor-page').waitFor();
  report.steps.push({name:'工作流空态文字和按钮居中且可开启模板',result:'PASS',detail:alignment});
  const vaultCheck=await (async()=>{
    await route('vault',74222);
    const form=page.locator('.vault-onboarding form');
    await form.waitFor({timeout:6500});
    const disposablePass='Test-Only-'+crypto.randomUUID()+'!';
    for(const input of await form.locator('input[type=password]').all()) await input.fill(disposablePass);
    await form.getByRole('button',{name:'创建并生成恢复密钥',exact:true}).click();
    await page.locator('.vault-onboarding .vault-check input').check({timeout:10000});
    await button(page,'进入安全保险箱').click();
    const header=page.locator('.vault-topbar.ui-page-boundary');
    await header.waitFor(); 
    const geometry=await header.evaluate(el=>{
      const host=el.closest('.tab-content-vault').getBoundingClientRect(),
        head=el.getBoundingClientRect(), rule=getComputedStyle(el,'::after');
      return {left:head.left-host.left+parseFloat(rule.left),right:host.right-head.right+parseFloat(rule.right),
        height:rule.height,layout:[head.left-host.left,host.right-head.right]};
    });
    assert(Math.abs(geometry.left)<1&&Math.abs(geometry.right)<1&&Math.abs(geometry.layout[0]-geometry.layout[1])<1,JSON.stringify(geometry));
    await shot('vault-edge-to-edge-divider-synthetic-empty');return geometry;
  })().catch(error=>({error:String(error)}));
  report.steps.push({name:'保险箱顶栏分隔线贴合页面边界（独立空库）',result:vaultCheck.error?'FAIL':'PASS',detail:vaultCheck});

  const libraryEntry=page.locator('[data-nav-entry="component-library"] .wb-nav-page');
  if(await libraryEntry.isVisible())await libraryEntry.click();
  else{
    await page.getByRole('button',{name:'更多功能入口',exact:true}).click();
    await page.getByRole('menuitemradio',{name:'组件库',exact:true}).click();
  }
  await page.locator('.cl-tabsbar').waitFor();
  const view=label=>page.locator('.cl-view-switch').getByRole('button',{name:label,exact:true});
  const tab=label=>page.locator('.cl-tabsbar').getByRole('tab',{name:label,exact:true});
  const resize=async width=>{await page.setViewportSize({width,height:850});await page.waitForFunction(w=>innerWidth===w,width);};
  await resize(1440);
  const card=page.locator('.cl-card .cl-card-hit').first();
  await card.waitFor(); await shot('1440-grid');
  for(const [label,sel,file] of [['列表','[role=columnheader]','list'],['树形','.cl-tree-toggle','tree'],['分组','.cl-group-heading','group']]){
    await view(label).click();await page.locator(sel).first().waitFor();await shot('1440-'+file);
  }
  await tab('工程索引').click();await page.locator('[role=columnheader]').first().waitFor();
  await shot('1440-engineering');
  await tab('设计系统').click();
  await page.locator('.cl-design-styles .cl-card-hit').first().waitFor();
  assert.equal(await page.locator('.cl-design-styles .cl-card-hit').count(),9);
  await shot('1440-design');
  await tab('组件').click(); await view('网格').click();

  const buttonCard=page.getByRole('button',{name:/^Select ·/}).first();
  await (await buttonCard.count()?buttonCard:card).click();
  const stage=page.locator('.cl-focus-canvas--runtime > .cl-preview-stage');
  await stage.waitFor();
  for(const width of [1440,1280,1024,760]){
    await resize(width);
    const sizes=await stage.evaluate(el=>{
      const host=el.querySelector('.cl-preview-host--fill'), content=el.querySelector('.cl-preview-content');
      const bounds=e=>e?e.getBoundingClientRect().toJSON():null;
      return {view:innerWidth,stage:bounds(el),host:bounds(host),content:bounds(content),documentWidth:document.documentElement.scrollWidth};
    });
    assert(sizes.host?.height>168,JSON.stringify(sizes));
    assert(sizes.documentWidth<=width+2,JSON.stringify(sizes));
    report.steps.push({name:'专注画布 '+width,result:'PASS',detail:sizes});await shot(width+'-focus');
  }
  await resize(1440);
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
  await shot('1440-dark-focus');
  assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));
  if(railResult.error || vaultCheck.error || bulkResult.some(r=>r.error))process.exitCode=1;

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

