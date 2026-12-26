param(
  [string]$ExternalLocation = (Join-Path $PSScriptRoot "..\..\src-tauri\target\debug"),
  [string]$Manifest = (Join-Path $PSScriptRoot "..\..\src-tauri\msix\AppxManifest.xml"),
  [string]$AssetsDir = (Join-Path $PSScriptRoot "..\..\src-tauri\msix\Assets"),
  [string]$WorkDir = (Join-Path $PSScriptRoot "..\..\tmp\desktop-shell-v3-package"),
  [string]$CertificateSubject = "CN=TaskDockDev",
  [string]$PfxPassword = "TaskDockDev!2026",
  [switch]$SkipCertificate,
  [switch]$Unregister
)

# 桌面壳层 v3 · 开发用稀疏 MSIX 身份包打包与注册脚本（不用于正式发布）。
# 流程（依据 Microsoft「Grant identity by packaging with external location manually」）：
#   1) 生成自签代码签名证书（Subject 必须等于清单 Publisher），导入当前用户 TrustedPeople；
#   2) makeappx 打包只含 AppxManifest.xml + Assets 的身份包（/nv 跳过文件路径校验）；
#   3) signtool 签名；把 Assets 部署到外部位置，再 Add-AppxPackage -Path <msix> -ExternalLocation <含 task-dock.exe 的目录>。
# 说明：task-dock.exe 必须已嵌入与清单一致的 <msix> 应用清单元数据（src-tauri/app-manifest.xml）。
#       清单引用的视觉资产（Square44x44Logo 等）运行时从外部位置解析，不来自 .msix；
#       Assets 缺失时，带包身份的窗口在任务栏会显示为空白图标。
$ErrorActionPreference = "Stop"

function Resolve-SdkTool([string]$name) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $kits = "C:\Program Files (x86)\Windows Kits\10\bin"
  if (Test-Path $kits) {
    $candidates = Get-ChildItem $kits -Directory | Sort-Object Name -Descending | ForEach-Object {
      Join-Path $_.FullName "x64\$name.exe"
    } | Where-Object { Test-Path $_ }
    if ($candidates) { return @($candidates)[0] }
  }
  throw "未找到 $name.exe（请安装 Windows SDK 10）"
}

if ($Unregister) {
  Get-AppxPackage -Name "TaskDock.DesktopShell" -ErrorAction SilentlyContinue | Remove-AppxPackage
  Write-Host "已移除 TaskDock.DesktopShell 身份包注册（开发证书保留在证书存储中，可手动移除）。"
  return
}

if (-not (Test-Path -LiteralPath $ExternalLocation)) { throw "外部位置不存在：$ExternalLocation" }
if (-not (Test-Path -LiteralPath $Manifest)) { throw "清单不存在：$Manifest" }
$ExternalLocation = (Resolve-Path -LiteralPath $ExternalLocation).Path
$exe = Join-Path $ExternalLocation "task-dock.exe"
if (-not (Test-Path -LiteralPath $exe)) {
  throw "外部位置缺少 task-dock.exe：$ExternalLocation"
}

$makeappx = Resolve-SdkTool "makeappx"
$signtool = Resolve-SdkTool "signtool"
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null
$identityDir = Join-Path $WorkDir "identity"
if (Test-Path $identityDir) { Remove-Item -Recurse -Force $identityDir }
New-Item -ItemType Directory -Force -Path $identityDir | Out-Null
Copy-Item -LiteralPath $Manifest -Destination (Join-Path $identityDir "AppxManifest.xml") -Force
Copy-Item -LiteralPath $AssetsDir -Destination (Join-Path $identityDir "Assets") -Recurse -Force
$msixPath = Join-Path $WorkDir "TaskDock.DesktopShell.identity.msix"
$pfxPath = Join-Path $WorkDir "TaskDockDev.pfx"
$cerPath = Join-Path $WorkDir "TaskDockDev.cer"

if (-not $SkipCertificate) {
  # 代码签名证书：EKU = Code Signing，Subject 与清单 Publisher 完全一致。
  $cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object {
    $_.Subject -eq $CertificateSubject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date)
  } | Select-Object -First 1
  if (-not $cert) {
    $cert = New-SelfSignedCertificate -Type Custom -KeyUsage DigitalSignature `
      -Subject $CertificateSubject -KeyExportPolicy Exportable `
      -CertStoreLocation "Cert:\CurrentUser\My" `
      -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}") `
      -FriendlyName "Task Dock Dev Cert"
  }
  $secure = ConvertTo-SecureString -String $PfxPassword -Force -AsPlainText
  Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $secure | Out-Null
  Export-Certificate -Cert $cert -FilePath $cerPath | Out-Null
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$trustStore = if ($isAdmin) { "Cert:\LocalMachine\TrustedPeople" } else { "Cert:\CurrentUser\TrustedPeople" }
$trusted = Get-ChildItem $trustStore | Where-Object { $_.Thumbprint -eq $cert.Thumbprint } | Select-Object -First 1
  if (-not $trusted) {
    Import-Certificate -FilePath $cerPath -CertStoreLocation $trustStore | Out-Null
    Write-Host "已将开发证书公钥导入 $trustStore（仅开发机；可手动移除）。"
    if (-not $isAdmin) {
      Write-Warning "当前不是管理员会话：Add-AppxPackage 可能只信任 LocalMachine\TrustedPeople。若注册报 0x800B0109，请用管理员 PowerShell 重新运行本脚本。"
    }
  }
  Write-Host "开发证书 Subject=$($cert.Subject) Thumbprint=$($cert.Thumbprint)"
}

Write-Host "打包身份 MSIX：$msixPath"
& $makeappx pack /o /d $identityDir /nv /p $msixPath
if ($LASTEXITCODE -ne 0) { throw "makeappx 失败：$LASTEXITCODE" }

Write-Host "签名身份 MSIX"
& $signtool sign /fd SHA256 /f $pfxPath /p $PfxPassword $msixPath
if ($LASTEXITCODE -ne 0) { throw "signtool 失败：$LASTEXITCODE" }

# 稀疏包清单引用的视觉资产在运行时从外部位置解析（不在 .msix 内），
# 必须先部署到外部位置（与 task-dock.exe 同级的 Assets），否则任务栏图标为空白。
$externalAssets = Join-Path $ExternalLocation "Assets"
if (Test-Path -LiteralPath $externalAssets) { Remove-Item -LiteralPath $externalAssets -Recurse -Force }
Copy-Item -LiteralPath $AssetsDir -Destination $externalAssets -Recurse -Force
if (-not (Test-Path -LiteralPath (Join-Path $externalAssets "Square44x44Logo.png"))) {
  throw "图标资产未部署到外部位置：$externalAssets"
}
Write-Host "已部署图标资产：$AssetsDir -> $externalAssets"

# 同版本重复注册会报 0x80073CF9：先精确移除本包名的旧注册。
Get-AppxPackage -Name "TaskDock.DesktopShell" -ErrorAction SilentlyContinue | Remove-AppxPackage
Write-Host "注册稀疏包：$msixPath + ExternalLocation=$ExternalLocation"
Add-AppxPackage -Path $msixPath -ExternalLocation $ExternalLocation -ErrorAction Stop
$registered = Get-AppxPackage -Name "TaskDock.DesktopShell" -ErrorAction Stop
if (-not $registered) { throw "注册后未查询到 TaskDock.DesktopShell" }
Write-Host "已注册：Name=$($registered.Name) Version=$($registered.Version) Family=$($registered.PackageFamilyName) External=$($registered.InstallLocation)"