import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { strict as assert } from "node:assert";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// Run from the repository root against the pinned current Debug binary and existing Vite.
const dir = path.resolve("tmp/visual-round3-final-20261204");
if (!process.env.VWB_EXE || !/^[0-9a-f]{64}$/i.test(process.env.VWB_EXE_SHA256 ?? ""))
  throw new Error("set VWB_EXE and VWB_EXE_SHA256 from the current build provenance");
const exePath = path.resolve(process.env.VWB_EXE);
const exeHash = createHash("sha256");
for await(const bytes of fs.createReadStream(exePath))exeHash.update(bytes);
const executableSha256=exeHash.digest("hex");
assert.equal(executableSha256,process.env.VWB_EXE_SHA256.toLowerCase());
const destination = path.resolve(process.env.VWB_NATIVE_OUT || dir);
fs.mkdirSync(destination,{recursive:true});
const out = fs.mkdtempSync(path.join(destination, "native-"));
const env = {...process.env, TASK_DOCK_DATA_DIR:path.join(out,"data"),
  WEBVIEW2_USER_DATA_FOLDER:path.join(out,"webview"), NO_PROXY:"127.0.0.1,localhost"};
fs.mkdirSync(env.TASK_DOCK_DATA_DIR,{recursive:true});
fs.mkdirSync(env.WEBVIEW2_USER_DATA_FOLDER,{recursive:true});
const python = spawnSync("python",[fileURLToPath(new URL("../round3-followup-20261204/native-zYXzl1/pngs.py",import.meta.url)),out],{encoding:"utf8"});
assert.equal(python.status,0,python.stderr);
const listen=await new Promise((ok,no)=>{const s=net.createServer();
  s.once("error",no); s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>ok(p));});});
env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port="+listen;
const fd=fs.openSync(path.join(out,"app.log"),"w");
const proc=spawn(exePath,[],{env,windowsHide:true,stdio:["ignore",fd,fd]});
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const paths=[
  "src/workbench/ProjectWorkspacePanel.tsx",
  "src/workbench/WorkbenchShell.tsx",
  "src/workspace/featureTaskNavigation.ts",
  "src/components/visual-workbench/VisualWorkbenchPanel.tsx",
  "src/components/visual-workbench/VisualCanvasSidebar.tsx",
  "src/components/visual-workbench/VisualPropertiesPanel.tsx",
  "src/components/collab/editors/AssetImage.tsx",
  "src/components/collab/editors/ImageAnnotator.tsx",
  "src-tauri/src/collab/assets.rs",
  "src-tauri/src/collab/visual.rs",
  "src-tauri/src/collab/model.rs",
  "src-tauri/src/collab/commands.rs",
  "src/components/visual-workbench/visual-workbench.css",
];
const sourceHashes=()=>Object.fromEntries(paths.map(file=>[file,sha(fs.readFileSync(file))]));
const summary={head:spawnSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).stdout.trim(),
  executableSha256, sourceHashes:sourceHashes(),
  startedAt:new Date().toISOString(), cases:[],screenshots:[],jsErrors:[]};
let browser, page;
const bounded=(p,ms,label)=>Promise.race([p,new Promise((_,bad)=>{
  const timer=setTimeout(()=>bad(new Error("timeout "+label)),ms);timer.unref();
})]);
async function poll(fn,label,timeout=18000){
  const deadline=Date.now()+timeout;
  let error;
  do { try{ const result=await fn(); if(result)return result; }catch(e){error=e;}
    await new Promise(resolve=>setTimeout(resolve,150));
  }while(Date.now()<deadline);
  throw new Error("timeout "+label+(error?": "+error:""));
}
const invoke=(p,cmd,args={})=>Promise.race([
  p.evaluate(async ({cmd,args})=>{try{return await window.__TAURI_INTERNALS__.invoke(cmd,args);}
    catch(err){throw new Error(cmd+": "+JSON.stringify(err));}},{cmd,args}),
  new Promise((_,fail)=>{const id=setTimeout(()=>fail(new Error("IPC timeout "+cmd)),25000);id.unref();})]);
const graph={nodes:[{id:"s",label:"开始",kind:"start",x:43,y:61,color:"#168c63"}],
  edges:[],layout:{direction:"LR",width:920,height:410}};
async function shot(name) {
  await page.screenshot({path:path.join(out,name+".png"),animations:"disabled"});
  summary.screenshots.push(name+".png");
}
async function test(name,fn){
  try {await fn();summary.cases.push({name,result:"PASS"});console.log("PASS",name);}
  catch(e){summary.cases.push({name,result:"FAIL",error:String(e)});process.exitCode=1;
    console.error("FAIL",name,e);await shot("failed-"+summary.cases.length).catch(()=>{});}
}
const imagePath = name => path.join(out,name+".png");
try {
  await poll(async()=>(await (await fetch("http://127.0.0.1:"+listen+"/json/list")).json()).some(p=>p.type==="page"),"CDP",75000);
  browser=await chromium.connectOverCDP("http://127.0.0.1:"+listen);
  async function byLabel(label){
    for(const p of browser.contexts().flatMap(context=>context.pages())){
      if(await bounded(p.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label),1200,"page metadata").catch(()=>null)===label) return p;
    }
  }
  let main=await poll(()=>byLabel("main"),"main",45000);
  await poll(()=>fs.readFileSync(path.join(out,"app.log"),"utf8").includes("窗口辅助模块初始化完成"),"app setup complete",90000);
  await poll(()=>bounded(main.evaluate(()=>document.readyState==="complete" && !!document.getElementById("root")?.childElementCount),2500,"main ready"),
    "main app mounted",16000);
  const skip=()=>main.getByRole("button",{name:"跳过引导",exact:true});
  if(await skip().isVisible().catch(()=>false)) await skip().click({timeout:8000}).catch(()=>{});
  const openWorkspace=async(requestId)=>{
    if(!await byLabel("workspace"))void invoke(main,"open_project_workspace_window",{projectId:null,requestId}).catch(e=>console.log(String(e)));
    return poll(()=>byLabel("workspace"),"workspace "+requestId,32000);
  };
  const uiWorkspace=main.getByRole("button",{name:"工作空间",exact:true}).first();
  try {
    await uiWorkspace.waitFor({timeout:16000});
    await uiWorkspace.click({timeout:6000});
    page=await poll(()=>byLabel("workspace"),"workspace from real main action",9000);
  } catch(firstUI) {
    console.log("Main workspace action did not materialize detached workbench; using real IPC",String(firstUI));
  }
  try {if(!page)page=await openWorkspace(1);}catch(firstOpen){
    console.log("Workspace did not materialize after first setup; retry on isolated main",String(firstOpen));
    await main.reload({waitUntil:"domcontentloaded",timeout:12000});
    main=await poll(()=>byLabel("main"),"main after reload",18000);
    if(await skip().isVisible().catch(()=>false)) await skip().click({timeout:8000}).catch(()=>{});
    page=await openWorkspace(2);
  }
  page.on("pageerror",e=>summary.jsErrors.push(e.message));
  await page.setViewportSize({width:1440,height:900});
  await page.locator(".wb-topbar").first().waitFor({timeout:60000});
  const addProject=async(name,key)=>invoke(page,"project_create",{input:{name,kind:"general",clientRequestId:key,directoryMode:"metadata_only"}});
  const ws=(await addProject("可视化遗留验收 A","visual-followup-a")).project.id;
  const scope=await invoke(page,"collab_visual_scope",{workspaceProjectId:ws});
  const other=(await addProject("可视化遗留验收 B","visual-followup-b")).project.id;
  const addDoc=(title,workspaceProjectId=ws)=>invoke(page,"collab_visual_workspace_create",{workspaceProjectId,
    input:{title,kind:"flowchart",sourceFormat:"json",sourceContent:JSON.stringify(graph)}});
  const graphic=await addDoc("规划功能真实跳转源画布");
  const feature=await invoke(page,"planning_create_feature",{projectId:scope.planningProjectId,input:{
    title:"真实计划唯一功能",description:"原生窗口功能定位",acceptance_criteria:"该功能已经展开并处于真实计划"}});
  await invoke(page,"collab_visual_link_add",{documentId:graphic.id,targetKind:"planning_feature",targetId:feature.id});
  await invoke(page,"workspace_set_active_project",{projectId:ws});
  await page.reload({waitUntil:"domcontentloaded"});
  await page.locator(".wb-topbar").first().waitFor({timeout:30000});
  summary.origin=new URL(page.url()).origin;
  const visualNav=page.getByRole("button",{name:"可视化",exact:true}).first();
  if(!(await visualNav.isVisible())){
    const workspaceNav=page.getByRole("button",{name:"工作空间",exact:true}).first();
    if(await workspaceNav.isVisible())await workspaceNav.click();
    const projectCard=page.getByText("可视化遗留验收 A",{exact:true}).last();
    if(await projectCard.isVisible())await projectCard.click();
    else void invoke(main,"open_project_workspace_window",{projectId:ws,requestId:2}).catch(e=>console.log(String(e)));
  }
  await visualNav.click({timeout:20000});
  const panel=page.getByRole("region",{name:"可视化工作台"});
  const sidebar=panel.getByRole("complementary",{name:"画布与资源"});
  const view=panel.locator(".collab-visual-viewer");
  const exact=name=>view.locator(".collab-visual-head").getByRole("button",{name,exact:true});
  const target=title=>sidebar.getByRole("button",{name:new RegExp(title)});
  const assertCenter=title=>view.locator(".collab-visual-title").getByText(title,{exact:true}).waitFor({timeout:12000});
  const assertSelected=async doc=>{
    await assertCenter(doc.title); await target(doc.title).waitFor({timeout:12000});
    await poll(async()=>await target(doc.title).getAttribute("aria-current")==="page","sidebar aria-current");
    assert.equal(await target(doc.title).count(),1);
  };
  let storeUrl;
  const requestFocus=async(root,id)=>{
    const wasConsumed=await page.evaluate(async({root,id,knownUrl})=>{
      // The current Dev process can import the store with a Vite HMR query.
      // Use that URL, never a second store singleton reconstructed by the test.
      const links=[...new Set(performance.getEntriesByType("resource")
        .map(r=>r.name).filter(href=>new URL(href).pathname==="/src/store/useUiStore.ts"))].reverse();
      for(const url of knownUrl?[knownUrl]:links){
        const {useUiStore}=await import(url);
        useUiStore.getState().requestWorkspaceVisualFocus(root,id);
        for(let i=0;i<25;i++){
          await new Promise(r=>setTimeout(r,40));
          if(!useUiStore.getState().workspaceVisualFocusRequest) return url;
        }
      }
      return null;
    },{root,id,knownUrl:storeUrl});
    assert(wasConsumed,"WorkbenchShell did not consume focus request from an existing store for "+id);
    storeUrl=wasConsumed;
  };
  const refresh=panel.getByRole("button",{name:"刷新画布"});
  const readDoc=(doc,root=ws)=>invoke(page,"collab_visual_workspace_get",{workspaceProjectId:root,id:doc.id});
  const expectReject=async(p,message)=>await assert.rejects(p,(e)=>message.test(String(e)),"must return the expected domain error, not timeout");
  await test("真实 WorkbenchHost 的 Planning Feature：摘要、取消保草稿、精确定位和返回",async()=>{
    await target(graphic.title).click();
    await assertSelected(graphic);
    await exact("编辑").click();
    await view.getByRole("button",{name:"添加判断节点"}).click();
    const draft=view.locator('[data-testid="graph-node"]').filter({visible:true});
    assert.equal(await draft.count(),2);
    const properties=panel.getByRole("complementary",{name:"对象属性与关联"});
    if(!await properties.isVisible()) await panel.getByRole("button",{name:"对象属性",exact:true}).click();
    const detail=page.getByRole("dialog",{name:"关联对象详情"});
    const open=async ()=>{
      await properties.getByRole("button",{name:"打开 "+feature.title+" 详情"}).click();
      await detail.getByText(feature.title,{exact:true}).first().waitFor({timeout:12000});
      await detail.getByRole("button",{name:"前往原始详情"}).click();
    };
    await open();
    const guard=page.getByRole("dialog").filter({has:page.getByRole("button",{name:/保存并继续/})});
    await guard.getByRole("button",{name:/^取消/}).click({timeout:12000});
    await assertSelected(graphic);
    assert.equal(await draft.count(),2);
    assert.equal((await readDoc(graphic)).revision,graphic.revision);
    await shot("planning-feature-draft-cancelled");
    // The detail overlay may remain when navigation is cancelled.
    if(await detail.isVisible())await detail.getByRole("button",{name:"前往原始详情"}).click();
    else await open();
    await guard.getByRole("button",{name:/保存并继续/}).click({timeout:12000});
    const back=page.getByRole("button",{name:"返回关联画布",exact:true});
    await back.waitFor({timeout:12000});
    const targetFeature=page.locator('[data-feature-id="'+feature.id+'"]');
    await targetFeature.getByText(feature.title,{exact:true}).waitFor({timeout:12000});
    await targetFeature.getByText("该功能已经展开并处于真实计划",{exact:true}).waitFor({timeout:12000});
    assert.equal(feature.project_id ?? feature.projectId,scope.planningProjectId);
    await shot("planning-feature-real-detail");
    await back.click();
    await assertSelected(graphic);
    assert.equal(JSON.parse((await readDoc(graphic)).sourceContent).nodes.length,2);
    await shot("planning-feature-return-canvas");
  });
  await test("外部定位：其他分页、搜索为空、连续定位及恢复普通分页",async()=>{
    await assertSelected(graphic);
    const older=await addDoc("外部定位第二页原始目标");
    const newest=[];
    for(let i=0;i<101;i++) newest.push(await addDoc("分页专项验收画布 "+String(i).padStart(3,"0")));
    await refresh.click();
    const total=sidebar.getByLabel("103 个画布",{exact:true});
    await total.waitFor();
    assert.equal(await target(older.title).count(),0,"seeded target must actually be outside page 1");
    await requestFocus(ws,older.id);
    await assertSelected(older); await total.waitFor(); await shot("external-focus-off-page");
    const search=sidebar.getByRole("textbox",{name:"搜索画布"});
    await requestFocus(ws,"synthetic-missing-document");
    await panel.getByRole("alert").waitFor();
    await assertSelected(older);
    const query="绝对不会命中验收专用词";
    await search.fill(query);
    const emptyTotal=sidebar.getByLabel("0 个画布",{exact:true});
    await emptyTotal.waitFor();
    await requestFocus(ws,newest[0].id);
    await requestFocus(ws,newest.at(-1).id);
    await assertSelected(newest.at(-1));
    await emptyTotal.waitFor();
    assert.equal(await search.inputValue(),query);
    assert.equal(await target(newest[0].title).count(),0);
    await shot("external-focus-empty-search");
    await search.fill("");
    await total.waitFor();
    await target(newest.at(-2).title).click();
    await assertSelected(newest.at(-2));
    assert.equal(await target(older.title).count(),0);
    // Opening B with a real cross-project request must purge A's selected
    // placement; then navigate back to A to continue the independent asset test.
    const otherDoc=await addDoc("仅项目 B 可见画布",other);
    await requestFocus(other,otherDoc.id);
    await assertSelected(otherDoc);
    assert.equal(await target(newest.at(-2).title).count(),0);
    await shot("external-focus-project-isolation");
    await requestFocus(ws,graphic.id);
    await assertSelected(graphic);
  });
  await test("窄窗口及沉浸：左右面板覆盖画布，Dialog 及遮罩在面板之上",async()=>{
    await assertSelected(graphic);
    const overlap=async (selector,wantDialog)=>await panel.evaluate((region,{selector,wantDialog})=>{
      const side=region.querySelector(selector),canvas=region.querySelector(".vwb-main");
      const a=side?.getBoundingClientRect(),b=canvas?.getBoundingClientRect();
      if(!a||!b)return null;
      const left=Math.max(a.left,b.left,0),right=Math.min(a.right,b.right,innerWidth);
      const top=Math.max(a.top,b.top,0),bottom=Math.min(a.bottom,b.bottom,innerHeight);
      if(right-left<4||bottom-top<4)return null;
      const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
      if(!(wantDialog?hit?.closest(".ui-dialog-mask"):hit&&side.contains(hit)))return null;
      return {panelZ:getComputedStyle(side).zIndex,
        dialogZ:wantDialog?getComputedStyle(hit.closest(".ui-dialog-mask")).zIndex:null};
    },{selector,wantDialog});
    const modeResults=[];
    try{
      for(const mode of ["compact","immersive"]){
        await page.setViewportSize({width:mode==="compact"?610:1440,height:900});
        if(mode==="immersive")await panel.getByRole("button",{name:"画布专注",exact:true}).click();
        for(const [name,selector,side] of [["画布列表",".vwb-left","left"],["对象属性",".vwb-right","right"]]){
          const button=panel.getByRole("button",{name,exact:true});
          if(await button.getAttribute("aria-expanded")!=="true")await button.click();
          const hit=await poll(()=>overlap(selector,false),mode+" "+side+" panel above canvas");
          await panel.getByRole("button",{name:"资源库",exact:true}).click();
          const dialog=page.getByRole("dialog",{name:"可视化资源库",exact:true});
          await dialog.waitFor();
          const mask=await poll(()=>overlap(selector,true),mode+" "+side+" global dialog above local overlay");
          assert(Number(mask.dialogZ)>Number(hit.panelZ));
          modeResults.push({mode,side,...mask});
          await shot("stack-"+mode+"-"+side);
          await dialog.getByRole("button",{name:"关闭",exact:true}).click();
          await dialog.waitFor({state:"hidden"});
          await button.click();
        }
      }
    }finally{
      const exitFocus=panel.getByRole("button",{name:"退出画布专注",exact:true});
      if(await exitFocus.isVisible())await exitFocus.click();
      await page.setViewportSize({width:1440,height:900});
    }
    summary.sideOverlayHits=modeResults;
  });
  await test("原生 IPC：哈希拒绝篡改、原图重导、历史和归档引用编辑",async()=>{
    const bug=await invoke(page,"collab_visual_workspace_import_image",{workspaceProjectId:ws,
      input:{path:imagePath("landscape"),title:"图片字节验收",kind:"bug_annotation"}});
    const id=JSON.parse(bug.sourceContent).assetId;
    const assets=await invoke(page,"collab_visual_asset_list",{projectId:scope.planningProjectId,documentId:bug.id});
    const asset=assets.find(item=>item.id===id); assert(asset);
    const root=fs.realpathSync.native(env.TASK_DOCK_DATA_DIR);
    const stored=fs.realpathSync.native(asset.path);
    assert(path.relative(root,stored).startsWith("collab-assets"+path.sep),"fixture only: do not write outside isolated store");
    const original=fs.readFileSync(stored);
    assert.equal(sha(original),asset.sha256);
    const read=()=>invoke(page,"collab_asset_read",{id,documentId:bug.id});
    const restore=(version,rev)=>invoke(page,"collab_visual_restore",{id:bug.id,version,expectedRevision:rev});
    const latest=await invoke(page,"collab_visual_update",{id:bug.id,expectedRevision:bug.revision,patch:{description:"保留历史原引用"}});
    assert.equal((await read()).width,960);
    fs.writeFileSync(stored,fs.readFileSync(imagePath("portrait")));
    await expectReject(read(),/图片完整性校验失败/);
    await expectReject(restore(bug.version,latest.revision),/图片完整性校验失败/);
    assert.equal((await readDoc(bug)).revision,latest.revision);
    await requestFocus(ws,bug.id);
    await assertCenter(bug.title);
    await view.getByText(/图片完整性校验失败/).waitFor({timeout:12000});
    assert.equal(await view.getByRole("img",{name:bug.title,exact:true}).count(),0);
    await shot("tampered-image-refused");
    await requestFocus(ws,graphic.id);
    await assertCenter(graphic.title);
    const imported=await invoke(page,"collab_visual_asset_import",{projectId:scope.planningProjectId,
      input:{path:imagePath("landscape"),documentId:bug.id}});
    assert.equal(imported.id,id);
    const repaired=fs.realpathSync.native(imported.path);
    assert(path.relative(root,repaired).startsWith("collab-assets"+path.sep));
    assert.equal(sha(fs.readFileSync(repaired)),asset.sha256);
    if(repaired!==stored)assert.equal(sha(fs.readFileSync(stored)),sha(fs.readFileSync(imagePath("portrait"))));
    const restored=await restore(bug.version,latest.revision);
    assert.equal(JSON.parse(restored.sourceContent).assetId,id);
    assert.equal((await read()).width,960);
    const archive=await invoke(page,"collab_visual_asset_archive",{id});
    assert.equal(archive.status,"archived");
    assert.equal((await read()).width,960);
    const updated=await invoke(page,"collab_visual_update",{id:bug.id,expectedRevision:restored.revision,
      patch:{description:"归档图片保留原引用"}});
    assert.equal(JSON.parse(updated.sourceContent).assetId,id);
    await restore(bug.version,updated.revision);
    for(const root of [ws,other]){
      await expectReject(invoke(page,"collab_visual_workspace_create",{workspaceProjectId:root,input:{
        kind:"bug_annotation",sourceFormat:"json",title:"禁止引用验证",sourceContent:bug.sourceContent}}),
        root===ws ? /归档图片/ : /资产|图片/);
    }
    await requestFocus(ws,bug.id);
    await assertCenter(bug.title);
    const image=view.getByRole("img",{name:bug.title,exact:true});
    await image.waitFor({timeout:12000});
    await poll(()=>image.evaluate(el=>el.naturalWidth===960),"archived original decoded");
    await shot("archived-image-existing-canvas");
    await exact("编辑").click();
    const chooser=view.getByRole("combobox",{name:"选择已有资产"});
    await chooser.click({timeout:10000});
    const archivedOption=page.getByRole("option",{name:/已归档/});
    await archivedOption.waitFor({timeout:10000});
    assert(await archivedOption.isDisabled(),"archived current image is no longer a selectable new reference");
    await shot("archived-image-disabled-new-choice");
  });
  const plansAssets=()=>invoke(page,"collab_visual_asset_list",{projectId:scope.planningProjectId});
  const prototypeSource=(...pages)=>JSON.stringify({viewport:{width:800,height:600},
    pages:pages.map((ids,p)=>({id:"page-"+p,components:ids.map((assetId,i)=>({
      id:"cell-"+p+"-"+i,type:"image",x:(i%10)*70,y:Math.floor(i/10)*65,w:64,h:60,props:{assetId},
    }))}))});
  const createProto=(title,sourceContent)=>invoke(page,"collab_visual_workspace_create",{workspaceProjectId:ws,
    input:{title,kind:"prototype",sourceFormat:"json",sourceContent}});
  const updateProto=(doc,sourceContent)=>invoke(page,"collab_visual_update",{id:doc.id,expectedRevision:doc.revision,
    patch:{sourceContent}});
  const assetRoot=()=>fs.realpathSync.native(path.join(env.TASK_DOCK_DATA_DIR,"collab-assets"));
  const safeAsset=(asset)=>{
    const folder=assetRoot(), filename=fs.realpathSync.native(asset.path), rel=path.relative(folder,filename);
    assert(rel && !rel.startsWith(".."+path.sep) && !path.isAbsolute(rel),"fixture must be inside isolated asset root");
    return filename;
  };
  const snapshot=async doc=>({
    doc:await readDoc(doc),
    versions:await invoke(page,"collab_visual_versions",{id:doc.id,page:1,pageSize:100}),
    total:(await invoke(page,"collab_visual_workspace_list",{workspaceProjectId:ws,page:1,pageSize:1})).total,
    assets:(await plansAssets()).map(asset=>asset.id).sort(),
    storedFiles:fs.readdirSync(assetRoot(),{recursive:true,withFileTypes:true}).filter(item=>item.isFile()).length,
  });
  const validationBudget=async (promise, match)=>{
    await assert.rejects(promise,error=>/["']code["']\s*:\s*["']VALIDATION_ERROR["']/i.test(String(error)) &&
      match.test(String(error)),"must be a structured Validation for the actual count/byte budget, not another error");
  };
  // Unique, small valid PNGs: a private ancillary chunk keeps source pixels
  // unchanged while creating distinct SHAs. The larger fixture is still a
  // tiny decoded image and is imported once, well below the 8 MiB per-file cap.
  const crc32=bytes=>{
    let crc=-1;
    for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    return (crc^-1)>>>0;
  };
  const uniquePng=(source,nonce,byteLength)=>{
    const data=Buffer.alloc(byteLength);
    data.writeUInt32BE(nonce,0);
    const content=Buffer.concat([Buffer.from("tdPk"),data]); // ancillary/private/reserved-valid/safe to copy
    const head=Buffer.alloc(4), tail=Buffer.alloc(4);
    head.writeUInt32BE(data.length);tail.writeUInt32BE(crc32(content));
    const iend=source.length-12;
    assert.equal(source.toString("ascii",iend+4,iend+8),"IEND");
    return Buffer.concat([source.subarray(0,iend),head,content,tail,source.subarray(iend)]);
  };
  await test("原生 IPC：64 资产通过，65 资产读前拒绝且不产生部分写入",async()=>{
    const png=fs.readFileSync(imagePath("not-yet-imported"));
    const assets=[];
    for(let i=0;i<65;i++){
      const filename=imagePath("budget-"+i);
      fs.writeFileSync(filename,uniquePng(png,i,i===0?1024*1024:4));
      assets.push(await invoke(page,"collab_visual_asset_import",{projectId:scope.planningProjectId,input:{path:filename}}));
    }
    const ids=assets.map(a=>a.id);
    assert.equal(new Set(ids).size,65);
    const allowed=await createProto("正好 64 个独立来源",prototypeSource(ids.slice(0,32),ids.slice(32,64)));
    assert.equal(JSON.parse(allowed.sourceContent).pages.flatMap(p=>p.components).length,64);
    const active=await snapshot(allowed);
    const all=prototypeSource(ids.slice(0,33),ids.slice(33));
    // If the implementation attempts to verify any byte before rejecting the
    // count, deliberately invalidating every candidate surfaces a hash error.
    // Assets belong to this isolated app. Restore them even if an assertion fails.
    const short=assets.map(asset=>safeAsset(asset));
    for(const file of short) assert(fs.statSync(file).isFile());
    const before=short.map(file=>fs.readFileSync(file));
    try{
      for(const file of short)fs.writeFileSync(file,Buffer.from([0]));
      await validationBudget(updateProto(allowed,all),/64(?!\s*MiB)/i);
      await validationBudget(createProto("不可提交的 65 个引用",all),/64(?!\s*MiB)/i);
      assert.deepEqual(await snapshot(allowed),active);
    }finally{
      short.forEach((file,i)=>fs.writeFileSync(file,before[i]));
    }
    summary.budgetCount={distinctAllowed:64,distinctDenied:65,unchangedDocumentRevisionVersionsAssets:true};
    const large=assets[0];
    const fileSize=fs.statSync(safeAsset(large)).size;
    const repeats=66;
    assert(fileSize*repeats>64*1024*1024,"naive per-slot summation must exceed budget");
    const repeated=await updateProto(allowed,prototypeSource(Array(repeats/2).fill(large.id),Array(repeats/2).fill(large.id)));
    assert.equal(JSON.parse(repeated.sourceContent).pages.flatMap(p=>p.components).length,repeats);
    assert.equal(repeated.revision,allowed.revision+1);
    summary.budgetRepeated={refs:repeats,unique:1,pages:2,uniqueBytes:fileSize,unDeduplicatedBytes:fileSize*repeats};
    const sample=assets.slice(1,10);
    const files=sample.map(asset=>safeAsset(asset));
    const originalSizes=files.map(file=>fs.statSync(file).size);
    const inflatedSize=8*1024*1024-1;
    const byteBudget=64*1024*1024;
    const stable=await snapshot(repeated);
    try{
      for(const file of files)fs.truncateSync(file,inflatedSize); // alters SHA, without reading/allocating the large payload here
      const preflightBytes=files.reduce((total,file)=>total+fs.statSync(file).size,0);
      assert(preflightBytes>byteBudget);
      const oversized=prototypeSource(sample.slice(0,4).map(a=>a.id),sample.slice(4).map(a=>a.id));
      await validationBudget(updateProto(repeated,oversized),/64\s*MiB|67108864/i);
      await validationBudget(createProto("不可提交的超字节引用",oversized),/64\s*MiB|67108864/i);
      assert.deepEqual(await snapshot(repeated),stable);
      summary.budgetSize={preflightBytes,byteBudget,distinct:sample.length,unchangedDocumentRevisionVersionsAssets:true};
    }finally{
      files.forEach((file,i)=>fs.truncateSync(file,originalSizes[i]));
    }
  });
  if(summary.jsErrors.length)process.exitCode=1;
} catch(e){
  summary.error=String(e); console.error(e); process.exitCode=1;
  if(page && !page.isClosed())await shot("fatal").catch(()=>{});
} finally {
  summary.finishedAt=new Date().toISOString();
  summary.sourceUnchangedDuringRun=JSON.stringify(summary.sourceHashes)===JSON.stringify(sourceHashes());
  if(!summary.sourceUnchangedDuringRun)process.exitCode=1;
  fs.writeFileSync(path.join(out,"evidence.json"),JSON.stringify(summary,null,2));
  console.log("evidence",out);
  if(browser)await bounded(browser.close(),3500,"detach WebView CDP").catch(()=>{});
  proc.kill(); fs.closeSync(fd);
}



