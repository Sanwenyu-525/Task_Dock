
param(
  [string]$PriorLinkLog = 'docs/visual-workbench/evidence/round3-final-20261204/rust-single-compile.log'
)
$ErrorActionPreference='Stop'
$evidence='docs/visual-workbench/evidence/round3-final-20261204'
$dir=Join-Path (Join-Path $PWD "tmp") ('taskdock-visual-integration-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
$env:TEMP=$dir; $env:TMP=$dir
$deps=(Resolve-Path -LiteralPath 'src-tauri/target/debug/deps').Path
$raw=Get-Content -LiteralPath $PriorLinkLog -Raw
$extern=@('task_dock_lib','rusqlite','serde_json','image','uuid','tracing','tracing_subscriber','sha2')
$argv=@('--test','--edition=2021','-C','debuginfo=0','-L',"dependency=$deps")
foreach($crate in $extern){
  $m=[regex]::Match($raw,('lib'+$crate+'-[0-9a-f]{16}'))
  if(-not $m.Success){throw "No observed crate fingerprint: $crate"}
  $file=(Resolve-Path -LiteralPath (Join-Path $deps ($m.Value+'.rlib'))).Path
  $argv+=@('--extern',"$crate=$file")
  if($crate -eq 'task_dock_lib'){
    "RUST_LIB_FILENAME=$($m.Value).rlib" | Set-Content "$evidence/rust-visual-direct-provenance.txt"
    "RUST_LIB_SHA256=$((Get-FileHash -LiteralPath $file).Hash)" | Add-Content "$evidence/rust-visual-direct-provenance.txt"
    "RUST_LIB_UTC=$((Get-Item -LiteralPath $file).LastWriteTimeUtc.ToString('o'))" | Add-Content "$evidence/rust-visual-direct-provenance.txt"
  }
}
foreach($match in [Regex]::Matches($raw,'"/LIBPATH:([^"]+)"')){
  $native=$match.Groups[1].Value.Replace('\\','\')
  if(Test-Path -LiteralPath $native){$argv+=@('-L',"native=$native")}
}
$manifest=(Resolve-Path -LiteralPath 'src-tauri/target/debug/tests-manifest.lib').Path
$argv+=@('-C',"link-arg=$manifest")
foreach($word in @('/NODEFAULTLIB:libvcruntimed.lib','/NODEFAULTLIB:vcruntime.lib','/NODEFAULTLIB:vcruntimed.lib','/NODEFAULTLIB:libcmtd.lib','/NODEFAULTLIB:msvcrt.lib','/NODEFAULTLIB:msvcrtd.lib','/NODEFAULTLIB:libucrt.lib','/NODEFAULTLIB:libucrtd.lib','/DEFAULTLIB:libcmt.lib','/DEFAULTLIB:libvcruntime.lib','/DEFAULTLIB:ucrt.lib')){
 $argv+=@('-C',"link-arg=$word")
}
$env:TASK_DOCK_DATA_DIR=Join-Path $dir 'data'
$failed=0
foreach($name in @('visual_workbench_assets_links','visual_workbench_p0')){
 $exe=Join-Path $dir "$name.exe"
 $argsForRun=$argv+@('--crate-name',$name,'-o',$exe,"src-tauri/tests/$name.rs")
 $argsForRun | Set-Content "$evidence/direct-$name-args.txt"
 & rustc +stable-x86_64-pc-windows-msvc @argsForRun *>&1 | ForEach-Object {$_.ToString()} | Tee-Object "$evidence/direct-$name-compile.log"
 $code=$LASTEXITCODE
 "COMPILE_EXIT=$code" | Tee-Object -Append "$evidence/direct-$name-compile.log"
 if($code -ne 0){$failed=$code;continue}
 $log="$evidence/direct-$name.log"
 "COMMAND $exe --test-threads=1" | Set-Content $log
 "SHA256=$((Get-FileHash -LiteralPath $exe).Hash)" | Add-Content $log
 & $exe '--test-threads=1' 2>&1 | Tee-Object -Append $log
 $code=$LASTEXITCODE
 "EXIT=$code" | Tee-Object -Append $log
 if($code -ne 0){$failed=$code}
}
exit $failed
