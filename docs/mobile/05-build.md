# 手机端构建与环境（Windows → Android）

> 只在 Windows 上验证过。命令均在 `apps/mobile` 或其 `android/` 下执行。
> `android/` 由 `expo prebuild` 生成且被 `.gitignore` 忽略——**不是**可手改的源文件。

## 1. 工具链

| 组件 | 版本/位置 | 说明 |
|---|---|---|
| Node / npm | 仓库现有版本 | 依赖已锁定在 `package-lock.json` |
| JDK | **17** | Expo 的 Gradle settings 插件用它做 toolchain；只有 JDK 22 时会尝试联网下载而失败 |
| Android SDK | `android/local.properties` 指向 | 需要 platform-tools 与对应 compileSdk |
| Gradle | 9.4.1（本机 `D:/Develop/mobile-stack-tools/gradle-9.4.1`） | 也可用 prebuild 生成的 wrapper |
| Expo SDK | 58.0.23 | RN 0.88.1 / React 19.3 / New Architecture / Hermes |
| 目标 ABI | 默认只出 `arm64-v8a` | 见 `android/gradle.properties` 的 `reactNativeArchitectures` |

## 2. 首次初始化

```bash
cd apps/mobile
npm install
npx expo prebuild --platform android    # 生成 android/（不入库）
```

`android/local.properties` 需要 `sdk.dir=...` 指向本机 SDK。prebuild 会**清空 `android/`**，
`local.properties` 随之丢失，必须重建，并且该 SDK 里要有 NDK 27.1（见 §6 第一行）。
prebuild 会按 `app.json` 重新生成 `versionName` / `versionCode` / 包名（`dev.taskdock.mobile`），
不要手改生成物。

## 3. 日常命令

```bash
cd apps/mobile
npx tsc --noEmit                       # 类型检查（提交前必须 exit 0）
npm run icons:generate                 # iconMap.json → iconAssets.g.ts（构建期位图）
npm run icons:check                    # 只校验生成物是否最新，不写文件
npm run android                        # 调试构建 + 装机（expo run:android）
```

图标生成器是 `scripts/gen-ui-icons.mjs`：路径全部相对脚本位置，不依赖盘符/用户名；
几何读取仓库已有的 `lucide-react`（根或 `apps/mobile` 的 `node_modules`），栅格化使用仓库已有的
Playwright + Chromium。环境准备只需 `npx playwright install chromium`，**不新增 npm 依赖**。
`iconMap.json` 的 `overrides` 用于少量业务图标的同语言微调；生成物首行的 `ICON_MAP_HASH`
由契约测试校验，改映射后必须重跑生成器。

Release 构建（本地临时构建；正式验收仍使用集成快照）：

```powershell
Set-Location -LiteralPath "D:\Develop\task_dock\apps\mobile\android"
& ..\..\..\scripts\with-agent-build.ps1 "D:\Develop\mobile-stack-tools\gradle-9.4.1\bin\gradle.bat" assembleRelease `
  -g "D:\Develop\mobile-stack-tools\gradle-home" `
  -I "D:\Develop\mobile-stack-tools\rn-mirrors.gradle" `
  -PreactNativeArchitectures=arm64-v8a `
  -Pandroid.enableMinifyInReleaseBuilds=false --no-daemon --console=plain
```

**必须显式带 `-Pandroid.enableMinifyInReleaseBuilds=false`**（2026-11-19 实测）：`expo prebuild` 重新
生成的 `android/gradle.properties` 默认 `android.enableMinifyInReleaseBuilds=true`，此时 R8 会重命名
全部本地 Expo 模块类（实测 `DeviceIdentityModule → oq0`、`ClipboardModule → k90`），而模板
`app/proguard-rules.pro` 里**没有** Expo 的 keep 规则；历史交付包（vc58/vc59/vc67）均为不混淆构建。
混淆版 APK 体积更小（33.5 MB vs 42.7 MB）、dex 从 4 个并成 1 个，但类名不可读且与历史基线不一致，
默认按不混淆交付。校验方式：解包 `classes*.dex` 后 `grep -ac DeviceIdentityModule` 应 > 0。

Gradle Home 有两套，别混用：默认 `~/.gradle`（已缓存 Gradle 9.4.1、JDK 17、依赖，无代理设置）；
共享 `D:\Develop\mobile-stack-tools\gradle-home`（`gradle.properties` 里代理写死 `127.0.0.1:7897`，
该端口随时可能失效——本机 Clash 实际监听端口会变，失效时任何下载都会失败）。

Windows 的 Android 调试与打包 npm 命令启动前通过共享入口检查[物理内存使用率](../DEVELOPMENT.md#windows-本机重型构建并发)：低于 85% 直接执行，达到或超过 85% 等待回落。自定义 Gradle 命令也通过上例的 PowerShell 入口执行。
`-g` 指共享 Gradle Home（复用缓存），`-I` 是 Maven 镜像初始化脚本——本机不加镜像会在
仓库 TLS 握手阶段失败。没有这套工具链时用 wrapper：

```bash
npm --prefix apps/mobile run build:android
```

产物：`android/app/build/outputs/apk/release/app-release.apk`。

装机与校验：

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
sha256sum android/app/build/outputs/apk/release/app-release.apk
adb shell pm path dev.taskdock.mobile        # 取设备上的路径
adb pull <设备路径> tmp/.../pulled.apk && sha256sum tmp/.../pulled.apk   # 两值必须一致
```

## 4. 版本管理

| 位置 | 字段 | 角色 |
|---|---|---|
| `app.json` | `expo.version` | **唯一事实源**（当前 `0.1.10`） |
| `app.json` | `expo.android.versionCode` | **唯一事实源**（当前 `58`） |
| `android/app/build.gradle` | `versionName` / `versionCode` | 生成物，prebuild 写入；不要当作源 |
| `src/screens/SettingsScreen.tsx` | 「关于 → 版本」 | 直接读 `app.json`，无需手改 |

规则：

- `versionCode` **单调递增**，永不回退。vivo 安装器会拒绝「已安装相同版本」的重装，
  报 `INSTALL_FAILED_ABORTED`，弹窗写「已安装相同版本」——这不是签名或权限问题，
  提升 `versionCode` 后重装即可（0.1.0/1 → 0.1.1/2 → 0.1.2/5 已实测通过）。
  同一版本名下来回调试时，可以只加 `versionCode`、不改 `version`。
- 改版本只改 `app.json`；如果直接手改了 `android/` 里的值，下次 prebuild 会被覆盖，
  不要依赖手改。本轮为不改 prebuild 目录，同时改了 `app.json` 与
  `android/app/build.gradle`（0.1.6 / 12），后续 prebuild 会以 `app.json` 为准。
- 正式发布前确认 `android/` 是重新 prebuild 出来的，而不是带旧补丁的残留目录。

## 5. 产物与磁盘

- `android/`、`ios/`、`node_modules/`、`*.apk` 不入库；构建缓存在 Gradle Home 与
  `android/.gradle`、`android/app/build`。
- 本任务只产出 APK 与日志，结束后不清理
  其他会话的缓存目录。
- 交付时记录：APK 相对路径、sha256、构建时间、构建命令与退出码。

## 6. 故障排查

| 现象 | 根因 | 处理 |
|---|---|---|
| prebuild 后构建报 `LicenceNotAcceptedException: ndk;27.1.12297006` | `expo prebuild` 会**清空整个 `android/`**（含 `local.properties`），Gradle 回退到 `ANDROID_HOME` 指向的 SDK，而那里没装 NDK 27.1 | 重建 `android/local.properties`，`sdk.dir` 指向装有 NDK 27.1 的 SDK（本机 `%LOCALAPPDATA%\\Android\\Sdk`） |
| Gradle 在下载依赖时 TLS 失败/超时 | 直连 Maven 不可用 | 加 `-I rn-mirrors.gradle`，用共享 `-g` Home |
| `settings.gradle` 阶段要求下载 JDK | 只有 JDK 22，toolchain 不匹配 | 装 JDK 17 并让 Gradle 用它 |
| `react-native-safe-area-context` codegen 报标识符过长 | Windows 260 字符路径上限 | 本工程**不依赖**该库，insets 用本地模块 `window-insets` + `src/lib/insets.ts` 纯 JS 兜底；若将来要换回，先缩短工程路径 |
| `Unable to delete .../app-release.apk` / `Device or resource busy` | 残留 `adb install` 进程占着文件 | 只结束那个 adb 进程，不要 `adb kill-server` 影响其他会话；再清目录重编 |
| 安装被拒，弹窗「已安装相同版本」 | 同 `versionCode` 重装 | 提升 `versionCode` 重编重装 |
| 通知栏小图标是系统默认图标/实心白块 | `app.json` 的 expo-notifications 插件没配 `icon`，回退到启动器图标（彩色图只取 alpha 会糊成一块）；或改了配置但没重跑 prebuild | 见 §7「通知图标」，配置后必须 prebuild + 重编装机 |
| 装机后通知栏仍显示旧图标/系统默认图标 | 系统（SystemUI/启动器）按包缓存了更新前的图标，重装 APK 不保证立即刷新 | 重启设备后再发一条通知确认；确认前不要判定为配置未生效（`dumpsys notification` 里 `icon=Icon(typ=RESOURCE pkg=dev.taskdock.mobile …)` 已指向新资源即配置正确） |
| `adb devices` 出现两条同机条目 | USB + 无线调试同时连接 | 所有命令加 `-s <serial>` 指定 |
| Git Bash 把 `/data/local/tmp` 变成 Windows 路径 | MSYS 路径转换 | `export MSYS_NO_PATHCONV=1` |
| `npm run typecheck` 在仓库根报 TS5112 | 根有 `tsconfig.json`，不能用显式文件列表 | 在 `apps/mobile` 下跑，或显式加 `--ignoreConfig` |
| `expo prebuild` 报 `SAFE_DELETE_BULK_CONFIRM_REQUIRED` | prebuild 要整目录清空 `android/`（约 2700 文件），超过批量删除阈值 50 | 前置 `CODEBUDDY_SAFE_DELETE_ENABLED=0`（删除走回收站，不硬删）；或先手工移走 `android/` |
| `npm test` 用例全过但调度器把任务记成 failed | vitest 跑完不退出，调度器 600s 超时终止子进程树 | 用例结果以日志里的 `Test Files / Tests passed` 为准；根治需排查残留句柄 |

## 7. 与桌面端构建的关系

两端构建完全独立：手机端不触发 Vite / Tauri / Rust 构建，桌面端改动也不会自动进入 APK。
唯一共享物是图标源 `src-tauri/icons/icon.png`（`node scripts/gen-icons.mjs` 生成 assets），
换图标后需要重跑脚本 + `npx expo prebuild`。

通知图标是另一套资源，不能直接复用彩色 `assets/icon.png`：

| 资源 | 用途 | 约束 |
|---|---|---|
| `assets/notification-icon.png` | 状态栏小图标 | **纯白 + 透明**单色；Android 只取 alpha 通道并统一染色，彩色图会被压成实心块。由 `node scripts/gen-notification-icon.mjs` 生成（24dp 基准、8× 输出、零依赖，几何与启动页 mark 同构） |
| `assets/icon.png` | 通知展开后右侧大图标 | 彩色启动器图标，经插件缩到 64dp 基准 |

两者在 `app.json` 的 expo-notifications 插件里声明（`icon` / `largeIcon`）；插件会写
`android/app/src/main/res/drawable-*/notification_icon.png`、`notification_large_icon.png`
（含 mdpi…xxxhdpi 五档）与 manifest 的 `expo.modules.notifications.default_notification_icon`、
`large_notification_icon` meta-data。改完必须 `npx expo prebuild --platform android`
（会清空 `android/`，记得重建 `local.properties`）→ Release 构建 → 装机核对状态栏与通知展开后的图标。
已排期的本地通知在触发时才解析图标，因此更新 APK 后无需重排提醒。
系统侧可能按包缓存旧图标：重装后首次通知仍显示旧图标时，先重启设备再用 `dumpsys notification`
核对 `icon=` 是否已指向 `dev.taskdock.mobile` 的 `drawable/notification_icon`，不要据此判定配置失败。

## 8. 发布配置：签名 / 混淆 / 备份 / 权限（2026-11-23）

`app.json` 的 `./plugins/withReleaseBuildConfig.js` 在每次 prebuild 时写回以下配置，
`android/` 仍不入库，**不要手改生成目录**。

### 8.1 两类产物

| 产物 | 混淆 | 签名 | 用途 |
|---|---|---|---|
| 内部调试安装包（默认） | `android.enableMinifyInReleaseBuilds=false`（插件写死） | debug.keystore | 日常自测、内部走查；崩溃栈可读，与 vc58 起的历史包一致 |
| 正式 Release | 命令行显式 `-Pandroid.enableMinifyInReleaseBuilds=true` | `TASKDOCK_UPLOAD_*` 四个环境变量 | 对外发布；必须验证混淆版 APK 后才可声明支持 |

`npm run build:android` 已显式带 `-Pandroid.enableMinifyInReleaseBuilds=false`，
与默认配置一致；构建混淆包时按 §3 通过共享入口调用 Gradle 并显式传 `true`。

正式签名只读环境变量，仓库不生成、不保存任何密钥：

```powershell
$env:TASKDOCK_UPLOAD_STORE_FILE = "D:\secure\taskdock-release.jks"
$env:TASKDOCK_UPLOAD_STORE_PASSWORD = "<从密钥库管理员处获取>"
$env:TASKDOCK_UPLOAD_KEY_ALIAS = "taskdock-release"
$env:TASKDOCK_UPLOAD_KEY_PASSWORD = "<从密钥库管理员处获取>"
```

未配置时 release buildType 退回 debug 签名 —— 这是**内部安装包**，不得作为正式发布件；
`apksigner verify --print-certs` 的 `CN=Android Debug` 是识别标志。

### 8.2 R8 keep 规则

模板 `app/proguard-rules.pro` 不含 Expo 模块规则，混淆会重命名本地模块类
（历史实测 `DeviceIdentityModule → oq0`）。插件在生成后追加（幂等）：

```
-keep class expo.modules.securehttp.** { *; }
-keep class dev.taskdock.modules.** { *; }
-keep class expo.modules.kotlin.** { *; }
-keepclassmembers class * extends expo.modules.kotlin.modules.Module { *; }
```

混淆包验收至少包含：解包 `classes*.dex` 后 `grep -ac DeviceIdentityModule` > 0、
`grep -ac SecureHttpModule` > 0，并在真机走一遍配对 + 同步 + 文件分块传输。
**未完成上述验证前，不得声称支持 R8。**

### 8.3 备份策略

`app.json` 设置 `android.allowBackup: false`（关闭 Auto Backup 与 Android 12+
设备迁移的数据抽取）：

| 数据 | 是否参与系统备份 | 说明 |
|---|---|---|
| 业务 SQLite（任务/笔记/收集箱/生活记录） | 否 | 跨设备靠同步通道重建，不依赖云备份 |
| 采集图片 / 语音（私有存储） | 否 | 原素材体积大且属敏感内容 |
| SecureStore 令牌 | 否 | 另有 `secure_store_backup_rules` 排除，双保险 |
| Personal Hub 身份文件 | 否 | 位于 `noBackupFilesDir/hub/`，本身不参与备份 |

设备迁移/恢复出厂后需要重新配对；这是有意取舍（身份与本机 Keystore 绑定，
恢复出的旧密文在另一台设备上也解不开）。

### 8.4 权限收敛

| 权限 | 处理 | 依据 |
|---|---|---|
| `SYSTEM_ALERT_WINDOW` | **移除**（`android.blockedPermissions`） | 仅 RN 开发悬浮层使用，Release 无场景 |
| `READ_EXTERNAL_STORAGE` | **移除** | 选图/选文件走 SAF（`ACTION_OPEN_DOCUMENT`），读取靠 URI 授权 |
| `WRITE_EXTERNAL_STORAGE`（maxSdk 32） | **保留** | Android 9 及以下保存到系统相册需要（`src/features/capture/album.ts`） |
| `CAMERA` / `RECORD_AUDIO` / `ACCESS_NETWORK_STATE` | 保留 | 采集、语音、计费网络判定 |

prebuild 后用 `aapt2 dump permissions` 或 `adb shell dumpsys package dev.taskdock.mobile`
核对；不要手改生成的 `AndroidManifest.xml`。

### 8.5 改了 app.json 必须重跑 prebuild（2026-12-14 实测）

`npm run build:android` 是 `cd android && gradlew assembleRelease`，**不会重新 prebuild**；
`expo run:android` 在 `android/` 已存在时同样不会重新生成。因此只要改了 `app.json`
（版本号、`allowBackup`、`blockedPermissions`、插件配置），而没重跑 prebuild，
构建出来的包用的仍是旧清单。

2026-12-14 审计实测：`android/` 生成于 2026-11-19，而 `allowBackup: false` 与
`blockedPermissions` 是 2026-11-26（commit `1a4a7c3`）才加的，导致当时目录里的清单为
`allowBackup="true"` 且带 `SYSTEM_ALERT_WINDOW` / `READ_EXTERNAL_STORAGE`。
执行 `npx expo prebuild --platform android --clean --no-install` 后恢复为
`allowBackup="false"` 与两条 `tools:node="remove"`，`build.gradle` 也补回了
`TASKDOCK_UPLOAD_STORE_FILE` 条件签名。

出包前的四项静态核对（不依赖真机）：

| 检查 | 期望 | 命令（`apps/mobile` 下） |
|---|---|---|
| 备份 | `allowBackup="false"` | `Select-String android\app\src\main\AndroidManifest.xml -Pattern 'allowBackup'` |
| 悬浮窗 | `SYSTEM_ALERT_WINDOW` 带 `tools:node="remove"` | 同上 `-Pattern 'SYSTEM_ALERT_WINDOW'` |
| 读存储 | `READ_EXTERNAL_STORAGE` 带 `tools:node="remove"` | 同上 `-Pattern 'READ_EXTERNAL_STORAGE'` |
| 正式签名入口 | 出现 `TASKDOCK_UPLOAD_STORE_FILE`（3 处） | `Select-String android\app\build.gradle -Pattern 'TASKDOCK_UPLOAD_STORE_FILE'` |

四项任一不符，先重跑 prebuild 再继续；不要手改生成目录。

## 配对与相机（2026-11-08）

- `expo-camera` 已加入依赖并在 `app.json` 声明插件（中文相机用途说明、关闭录音权限）；
  `npx expo prebuild --platform android` 会生成 `android.permission.CAMERA`。
- `plugins/withCleartextTraffic.js` 是本地配置插件，prebuild 时给 `<application>` 加
  `android:usesCleartextTraffic="true"`：本轮配对传输是局域网 HTTP（用户确认的 v1 基线），
  Android 9+ 默认拦截明文，不加会表现为「配对请求超时」。TLS 计划见
  [06-pairing.md](06-pairing.md) §5，升级 TLS 后应删除该插件并重新 prebuild。
- `android/` 是生成目录：prebuild 会清空它，构建前必须重建 `android/local.properties`
  （`sdk.dir` 指向含 NDK 27.1 的本机 SDK）；本机 release 构建命令不变（§3）。
- 只出真机 ABI 时附加 `-PreactNativeArchitectures=arm64-v8a`，不要手改生成目录。

## 文件互传（2026-11-09）

- `expo-file-system` 已从 `expo` 的嵌套依赖提升为**直接依赖**（`~58.0.13`）。它是原生模块，
  必须重新 `npx expo prebuild --platform android` 并重编 APK 才会进入安装包；
  仅改 JS 不会生效。模块提供 `File.pickFileAsync`、SAF `Directory.pickDirectoryAsync`、
  `FileHandle` 与 `File.preview`，不需要 `expo-document-picker` / `expo-sharing`。
- 本机在无 npm 网络时按 lock 中同版本条目补齐了 `package-lock.json` 并把包复制到
  `node_modules`；有网络的机器执行 `npm install` 会自行对齐，不要重复添加依赖。
- 本机曾出现 `hermesc.exe` 带 Low 完整性标签、`-emit-binary` 写文件 `permission denied`
  （连 1 行脚本都失败）：把普通目录下的中等完整性副本硬链接回
  `node_modules/hermes-compiler/hermesc/win64-bin/hermesc.exe` 即可。这是 node_modules
  的 ACL 状态，不是项目配置；不要为此改 Gradle/JS 代码。
- 文件互传的协议与上限见 [08-file-transfer.md](08-file-transfer.md)。

## 变更记录

- 2026-11-08 首版：记录 JDK 17、镜像 Gradle、长路径约束与版本号提升流程。
- 2026-11-08 通知图标：补充 expo-notifications `icon`/`largeIcon` 资源分工、单色约束与
  `gen-notification-icon.mjs` 生成流程；故障表增加「图标仍是系统默认」一行。
- 2026-11-08 配对：补充 expo-camera 权限、明文 HTTP 配置插件与 prebuild 后重建
  `local.properties` 的约束。
- 2026-11-09 同步 v1.1：版本提升到 0.1.6 / versionCode 13；本轮未重跑 prebuild，
  `app.json` 与 `android/app/build.gradle` 同步手改，后续 prebuild 以 `app.json` 为准。
  最终 APK sha256 `ad349b80…`。
- 2026-11-09 文件互传：`expo-file-system` 提升为直接依赖；原生模块必须 prebuild + 重编
  APK 才生效。记录无 npm 网络时 lock/node_modules 的补齐方式与不要重复引入的边界。
  补记 `hermesc.exe` Low 完整性导致 `permission denied` 的环境处理；最终 APK
  0.1.6/vc13 sha256 `6356f581…`（arm64-v8a，非 debuggable）。
- 2026-11-09 文件互传 UI 真机走查：vc14 → vc18 连续覆盖安装（仅改 JS，未重跑 prebuild）。
  vivo 的 `start_confirmation_activity=0` 仍可能被「安全守护」拦截，需要在安装器里
  勾选「已了解应用的风险检测结果」再点「继续安装」；安装后把该全局设置恢复为 1。
  最终 APK 0.1.6/vc18 sha256 `605cbc8a…`（arm64-v8a，非 debuggable）。本轮同时修复
  取消竞态与 SAF 半成品清理，见 [08-file-transfer.md](08-file-transfer.md) §5。
- 2026-11-09 设备 Tab 与文件类型图标（vc20/vc21）：仅改 JS，vc20 增量构建 2m45s，
  vc21 补入口文案后 2m01s。vc19 安装被 vivo 安全守护拦截后，vc20/vc21 在解锁状态下
  直接 `adb install -r` 成功（仍临时把 `start_confirmation_activity` 置 0，安装后恢复 1）。
  最终 APK 0.1.6/vc21 sha256 `3cdd309d…`，30,859,837 B（arm64-v8a，非 debuggable）；
  vc20 为文案修正前的中间产物，不作为交付件。
- 2026-11-15 vc58 Release 交付：`0.1.10 / versionCode 58`，arm64-v8a，Release，
  `BUILD SUCCESSFUL in 9m 8s`，555 actionable tasks（337 executed / 190 from cache /
  28 up-to-date），exit 0。APK 31,552,413 B，
  SHA-256 `394F8E324168B114CF463903FA6BC729DBE084DB5F4AE155AEF000504E39661E`；
  `aapt2 dump badging` 为 `versionCode='58' versionName='0.1.10'`，minSdk 24 / targetSdk 36；
  `apksigner verify` 通过（v2 true，v1/v3 false），证书 SHA-256
  `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`；
  `zipalign -c -v 4` 通过。已用 `adb install -r` 安装到 vivo V2323A，手机
  `versionCode=58 / versionName=0.1.10 / lastUpdateTime=2026-11-15 17:26:41`；从手机
  `pm path` 拉取的 base.apk 与构建 APK SHA-256 完全一致。构建与证据见
  `tmp/acceptance/mobile-p0-cross-device/revalidation-vc58/evidence/`。该 APK 构建于 17:24 的工作树快照；18:15 之后其他会话又修改了部分 UI/nav 文件，未重新构建 vc58，故该哈希不能代表 18:28 最终工作树的逐字节重建。
- 2026-11-15 vc59 Release 交付（第三轮）：`0.1.11 / versionCode 59`，arm64-v8a，
  `BUILD SUCCESSFUL in 5m 9s`，555 tasks（11 executed / 544 up-to-date）。APK 31,604,153 B，
  SHA-256 `E40194FEF85A98B80368E3AEF9CD73DB85B4293B55C55BFCB33D2BDCBDD17990`；
  `aapt2 dump badging` 为 `versionCode='59' versionName='0.1.11'`，minSdk 24 / targetSdk 36；
  `apksigner` V2 signer `CN=Android Debug`，证书 SHA-256
  `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`；ABI 仅 `arm64-v8a`。
  已 `adb install -r` 到 vivo V2323A，`versionCode=59 / versionName=0.1.11 /
  lastUpdateTime=2026-11-15 19:49:51`；从手机拉取的 base.apk 与构建包 SHA-256 完全一致。
  构建成功参数为 `-Xmx2048m -XX:MaxMetaspaceSize=512m`、`--max-workers=2 --no-daemon`、
  `-PreactNativeArchitectures=arm64-v8a`；`-Xmx3072m` 曾在 R8 阶段 OOM（`arena.cpp:79`）。
  原生分享模块、`ShareIntentModule.kt` 与 Manifest filter 已进入该 APK，并在真机验证相册图片分享。
  **快照漂移**：vc59 构建完成后，其他会话把 `app.json` / `build.gradle` 提升到
  `0.1.12 / versionCode 60`；当前工作树不再是 vc59 的同一快照，不能把 vc59 哈希当作
  vc60 构建产物。若要交付 vc60，必须重新 prebuild + Gradle + 安装 + 受影响真机复验。
  证据目录：`tmp/acceptance/mobile-p0-cross-device/final-round3/`（`build-results.md`、
  `evidence/apk-release.log`、`taskdock-vc59-release.apk`）。
- 2026-11-16 vc66 Release（快捷入口横向轨道验收用）：`0.1.18 / versionCode 66`，**仅 x86_64**
  （模拟器 ABI；本轮未构建 arm64-v8a，故未安装到 vivo 真机）。构建经
  `node scripts/build-sched.mjs` 排队（任务 `h-mwjara6g-1763c3`），`BUILD SUCCESSFUL in 3m39s`；
  参数 `GRADLE_OPTS=-Xmx1536m -XX:MaxMetaspaceSize=384m`、`NODE_OPTIONS=--max-old-space-size=3072`、
  `--max-workers=1`。APK 33,495,990 B，SHA-256
  `E05151E102E01B8478DE21CFD74EF72065EFE363343C11EFF8886D80DC599D83`；`aapt2 dump badging` 为
  `versionCode='66' versionName='0.1.18'`、`native-code: 'x86_64'`。已 `adb install` 到
  `emulator-5554`（1080×2400 / density 480 = 360dp）并由 `tmp/acceptance/mobile-entry-rail/`
  截图验收。**快照漂移**：该构建之后其他会话已把 `app.json` 提到 `0.1.19 / versionCode 67`，
  且共享工作区含他人未完成改动，因此 vc66 哈希只代表构建当时的 JS/Rust 混合工作树，
  不能当作后续 vc67 或集成快照的产物。
- 2026-11-19 vc68 Release（`device-identity` 原生模块入包）：`0.1.20 / versionCode 68`，
  **仅 arm64-v8a**（真机）。因 11-19 新增本地原生模块 `apps/mobile/modules/device-identity`，
  必须重新 `expo prebuild`（会清空 `android/`，需重建 `local.properties`）。
  构建两轮：第 1 轮 R8 开启（`h-mwnlwqqg-70b647`，`BUILD SUCCESSFUL in 8m39s`，631 tasks，
  APK 33,505,739 B，sha256 `5634749889846ac390a2fe1cc69f3b8ac5f126ed59333255ea43eaa67b206001`），
  发现本地模块类被重命名（`DeviceIdentityModule → oq0`）且模板无 Expo keep 规则；
  第 2 轮加 `-Pandroid.enableMinifyInReleaseBuilds=false`（`h-mwnmy2cc-680461`，
  `BUILD SUCCESSFUL in 4m14s`，633 tasks / 32 executed），**交付此版**：
  APK 42,680,172 B，SHA-256 `90757B4F5C95062F04836411FD8E9F4BCD8AA67480788C64FA64609A32D3920E`；
  `aapt2 dump badging` 为 `versionCode='68' versionName='0.1.20'`，minSdk 24 / targetSdk 36，
  仅 `arm64-v8a`；`apksigner` V2 证书 SHA-256 `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`
  （与 vc58/vc59/vc67 同证书，可覆盖安装）；`zipalign -c -v 4` 通过；dex 内 `DeviceIdentityModule`、
  `Ed25519Ops`、`KeystoreAes` 等均为原始类名。**真机安装与运行未执行**（全程无设备连接），
  报告与证据见 `tmp/acceptance/mobile-apk-vc68/`。本次产物为**工作树包，非正式集成包**
  （移动端任务尚未进入集成台账；移动端源码与快照 `snap-13` 内容一致）。
- 2026-11-23 发布配置治理：新增 `plugins/withReleaseBuildConfig.js`（内部包默认关闭 R8、
  正式签名只读 `TASKDOCK_UPLOAD_*` 环境变量、本地 Expo 模块 keep 规则幂等追加）；
  `npm run build:android` 显式传 `-Pandroid.enableMinifyInReleaseBuilds=false`；
  `app.json` 关闭系统备份（`allowBackup=false`）并移除 `SYSTEM_ALERT_WINDOW` /
  `READ_EXTERNAL_STORAGE`，保留 Android ≤9 保存相册所需的 `WRITE_EXTERNAL_STORAGE`。
  **本轮未执行 prebuild/Release 构建**：工作区 `android/` 为旧生成物，配置需下次
  prebuild 后生效；混淆版 APK 与正式签名均未验证（见 §8）。
- 2026-12-26 vc79 Release（配对后自动探测，配套桌面端配对在线状态修复）：
  `0.1.31 / versionCode 79`，arm64-v8a，不混淆 Release 内部包。`BUILD SUCCESSFUL in 2m 17s`
  （823 tasks：35 executed / 788 up-to-date），exit 0，构建时间 16:12:31–16:16:37。
  APK `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`（副本
  `tmp/acceptance/mobile-apk-vc79/taskdock-0.1.31-vc79-arm64.apk`），96,558,493 B，
  SHA-256 `390C175C8476E9D6C8FEB07D03C2A1324EFA1871C79DCEA52A260000653FC233`；
  `aapt2 dump badging` 为 `versionCode='79' versionName='0.1.31'`、`native-code: 'arm64-v8a'`；
  `apksigner verify` V2 通过（`CN=Android Debug`，证书 SHA-256
  `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`）；`zipalign -c 4` 通过；
  dex 内 `DeviceIdentityModule`、`SecureHttpModule` 保持原名；JS bundle 含配对后探测文案。
  已用 `adb install -r` 安装到 vivo V2323A（无线 adb）：`versionCode=79 / versionName=0.1.31 /
  lastUpdateTime=2026-12-26 16:18:51`；从手机 `pm path` 拉回的 base.apk 与构建 APK SHA-256 一致。
  **工作树包说明**：产物来自共享工作树（Git HEAD `40f90ae` + 481 项未提交/未跟踪改动，含手机端
  其他在途修改），不是正式集成快照。
  构建参数：经 `scripts/with-agent-build.ps1` 调用 `android\gradlew.bat assembleRelease
  -PreactNativeArchitectures=arm64-v8a --offline --no-daemon --console=plain`。本轮环境注意：
  共享 `gradle-home` 写死的代理 `127.0.0.1:7897` 未监听且缺 `foojay-resolver-convention:1.0.0`
  缓存，改用默认 `~/.gradle`（依赖缓存完整）并加 `--offline`；**Gradle 9.4.1 下不要传
  `-Pandroid.enableMinifyInReleaseBuilds=false`**——点号 `-Pandroid.*` 会在项目中生成空字符串
  属性 `android`，使 `project.android` 解析成 `String`，`expo-constants` 的
  `get-app-config-android.gradle:19` 报 `No such property: libraryVariants for class:
  java.lang.String`。不混淆由 `android/gradle.properties` 已有的
  `android.enableMinifyInReleaseBuilds=false` 保证（`npm run build:android` 脚本仍带该参数，
  当前环境下需修正）。
- 2026-12-26 vc81 Release（修复投屏启动即早断）：`0.1.32 / versionCode 81`，arm64-v8a，
  不混淆 Release 内部包；`CastForegroundService` 启动新会话时不再误调 `stopSession()`。
  经 `scripts/with-agent-build.ps1` 调用 `android\gradlew.bat assembleRelease
  -PreactNativeArchitectures=arm64-v8a --offline --no-daemon --console=plain`，
  `BUILD SUCCESSFUL in 2m 54s`（823 tasks：47 executed / 776 up-to-date），exit 0。
  APK 副本 `tmp/acceptance/mobile-apk-vc81/taskdock-0.1.32-vc81-arm64.apk`，96,562,745 B，
  SHA-256 `201BE4F9879E6F46AA5AE87AF641E0C6F9550D1834E930B56EAF5D7A3803CBCE`；
  `aapt2 dump badging` 为 `versionCode='81' versionName='0.1.32'`、`native-code: 'arm64-v8a'`；
  `apksigner verify` V2 通过（同 vc79 调试证书）、`zipalign -c 4` 通过；构建日志确认
  `:cast-stream:compileReleaseKotlin` 已重新执行。已 `adb install -r` 安装到 vivo V2323A：
  `versionCode=81 / versionName=0.1.32 / lastUpdateTime=2026-12-26 16:30:39`，从手机回拉的
  `base.apk` SHA-256 与构建包一致。**工作树包说明**：共享工作树含其他会话在途改动（含 16:23
  对 `app.json`/`build.gradle` 的 versionCode 80 提升，本轮在其上递增为 81；以及采集/配对页改动），
  非正式集成快照；真机投屏端到端复验待用户操作。
