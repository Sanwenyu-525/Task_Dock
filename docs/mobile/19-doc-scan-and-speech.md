# 19 · 文档扫描（四角透视校正）与语音转文字

2026-12-14 落地。两项能力都**不引入第三方 SDK、不新增依赖**：

- 扫描：手动拖四个角 → `Matrix.setPolyToPoly(…, 4)` 做透视拉伸，全在 `TaskDockMedia` 里完成；
- 转文字：走 Android 系统 `SpeechRecognizer`，Android 13+ 用 `createOnDeviceSpeechRecognizer` 纯离线。

对应代码：`src/domain/scan/corners.ts`、`modules/media-store/**/MediaStoreModule.kt`、
`modules/speech-recognition/`、`src/features/capture/components/QuadCropOverlay.tsx`、
`src/features/capture/CaptureScanScreen.tsx`、`src/screens/CaptureScreen.tsx`。
采集入口的背景见 [14-capture-and-quick-entry.md](14-capture-and-quick-entry.md)。

## 1. 文档扫描

### 1.1 为什么不做自动边缘检测

自动找纸边要么依赖 ML Kit（GMS 机型限定，vivo 不可用），要么在原生侧写一套 Canny + 霍夫，
两样都要么不可用、要么收益不足以抵消维护成本。**明确不做**：
取景框只做对齐辅助，四个角由用户在编辑页手动拖，拖完立刻能看到校正后的有效像素尺寸。
需要 OCR 时另开任务，本模块不提供。

### 1.2 三层结构

| 层 | 文件 | 职责 |
|---|---|---|
| 纯函数 | `src/domain/scan/corners.ts` | 排序、凸性、面积、边长、输出尺寸、校验、归一化换算 |
| 原生 | `modules/media-store`（`TaskDockMedia.warpQuadAsync`） | 解码 → EXIF 方向纠正 → `setPolyToPoly` → 编码 JPEG |
| UI | `QuadCropOverlay` + `CaptureScanScreen` 编辑页 | 四个可拖角点、实时校验、应用/取消/重置 |

纯函数单测：`src/domain/scan/__tests__/corners.test.ts`（25 例）。
服务层落盘单测：`src/features/capture/__tests__/serviceWarp.test.ts`（4 例，真 SQLite + 内存文件系统）。

导出的纯函数：`orderQuad` / `isConvexQuad` / `quadArea` / `quadEdgeLengths` /
`estimateOutputSize` / `clampQuadToImage` / `validateQuad` / `defaultQuad` /
`normalizeQuad` / `denormalizeQuad` / `quadToFlatArray`；
常量 `MIN_QUAD_AREA_RATIO = 0.05`、`MIN_EDGE_LENGTH = 8`、`DEFAULT_QUAD_INSET = 0.04`。

### 1.3 坐标系（唯一约定）

四角用**归一化坐标 0..1**，原点在「屏幕方向」（已应用 EXIF 方向）整图的左上，
顺序固定 `tl → tr → br → bl`。三处共用同一套坐标，不做二次换算：

1. `QuadCropOverlay` 摆放角点：`display.x + quad.tl.x * display.width`；
2. `validateQuad` 前用 `denormalizeQuad(quad, page.width, page.height)` 换成像素；
3. 原生用**解码后位图的实际宽高**乘同一组归一化值（不是原始文件尺寸），
   因此 `inSampleSize` 采样取整不会让选区偏移。

原生的 4 个目标点固定是 `(0,0) (W,0) (W,H) (0,H)`，即输出必为正矩形。

### 1.4 输出尺寸与内存

- 宽 = 上下边长均值，高 = 左右边长均值（透视严重时近端边更长，按最大边输出只会更糊）；
- 长边 `maxDimension`（默认 3000，夹在 512..4096）、总像素上限 12MP（≈48MB ARGB_8888）；
- 解码预算 = 目标像素 × 4 + 1MP，超 48MP 的原图不会整张解码；
- 输出先铺白底：透视校正后角落必有空区，白底比黑块更接近纸张；
- 输出重新编码为 JPEG，EXIF（含 GPS）随编码丢弃；
- 一次只处理一页，PDF 仍按 1.6MP/页嵌入（见 14 §3）。

JS 的 `estimateOutputSize` 与 Kotlin 的算法逐行一致，所以预览里显示「校正后约
2400×3300 px」就是真实输出尺寸。

### 1.5 拒绝条件与提示

| 原因 | 触发 | 界面文案 |
|---|---|---|
| `degenerate` | 最短边 < 8px（四个角被拖到一起） | 四个角靠得太近，请把角点拖到纸张的四个角上 |
| `concave` | 四点自交或凹 | 角点交叉了，请按「左上 → 右上 → 右下 → 左下」的顺序摆放 |
| `too-small` | 面积 < 画面 5% | 选中的区域太小，请重新选择纸张范围 |

校验不通过时「应用校正」按钮直接禁用，并把原因显示在预览底部，
不让用户点上去才失败。原生侧还有两道兜底：`setPolyToPoly` 返回 false
（"四角位置无效（可能自交或重合）"）、选区小于 8px（"选区太小"）。

### 1.6 与既有矩形裁剪的关系

两者都在同一张页上，互不替代：**裁剪**裁掉画面边缘（比如手指），
**四角校正**把斜拍的纸拉正。旋转 90° 后四角与裁剪框都重置为默认值，
避免「旋转后旧角点落在纸外」。

### 1.7 验收方法（真机未执行）

```powershell
cd apps/mobile
npx tsc --noEmit                 # exit 0
npx vitest run src/domain/scan   # 25 例
npx vitest run src/features/capture/__tests__/serviceWarp.test.ts  # 4 例
cd android && .\gradlew.bat :media-store:compileDebugKotlin
```

手工清单（**当前无真机，标注 ENVIRONMENT BLOCKED**）：
斜拍 A4（明显透视）→ 拖四角 → 输出正向矩形且文本可读；凹四边形被拒绝且有提示；
连续 5 页不 OOM；旋转 90° 后重拍一页仍能校正。

## 2. 语音转文字

### 2.1 能力矩阵

| 系统 | 走哪条路 | 是否离线 | 界面要求 |
|---|---|---|---|
| Android 13+ 且已装中文离线包 | `createOnDeviceSpeechRecognizer` | **是**，声音不出设备 | 显示「本机支持离线识别」 |
| Android 13+ 未装离线包 | 回退 `createSpeechRecognizer` | 否，可能经厂商服务 | 必须显示原因（`ERROR_LANGUAGE_UNAVAILABLE` → 提示装离线包或改用录音） |
| Android 12 及以下 | `createSpeechRecognizer` + `EXTRA_PREFER_OFFLINE` | 取决于厂商 | 明示「识别结果会经过系统语音服务」 |
| 无识别服务（部分无 GMS 机型） | — | — | 「转成文字」分段禁用，点击给出原因 |

`getCapabilitiesAsync()` 的返回直接驱动 UI：`available` / `onDevice` / `permission` / `sdkInt` / `reason`。
**没有伪造路径**：能力探测不到就不显示可用的识别入口。

### 2.2 原生接口（`modules/speech-recognition`）

| 接口 | 说明 |
|---|---|
| `getCapabilitiesAsync()` | 能力探测，见上表 |
| `listenAsync({language, preferOnDevice, maxDurationMs})` | 一次识别 = 一个 Promise；拿到最终文本或错误才结束 |
| `stopListening()` | 用户点「说完了」；系统仍回调最终结果 |
| `cancelListening()` | 放弃本次识别并释放麦克风 |
| 事件 `onSpeechPartial` | 边说边出的中间结果，只用于展示 |
| 事件 `onSpeechState` | `starting / ready / speech / processing / done / error` |

实现要点：
- `SpeechRecognizer` 必须在主线程创建与调用，所有入口都 `Handler(Looper.getMainLooper()).post`；
- 同一时刻只允许一个会话，重复调用直接 `E_BUSY`，不排队（排队会两路抢麦克风）；
- 超时由 `maxDurationMs`（默认 60s，夹在 5s..180s）控制，到点 `stopListening` 后仍拿不到结果即 `timeout`；
- 每次会话结束都 `destroy()`，不在堆里留识别器。

### 2.3 与录音互斥

`SpeechRecognizer` 自己占用麦克风，和 `MediaRecorder` 同时开必然 `ERROR_AUDIO` / `ERROR_BUSY`。
因此语音页是**两种模式**，不是两个按钮：

- 「录音保存」：保留原始音频（AAC），转写靠手动补要点；
- 「转成文字」：直接写进采集正文，不产生音频文件。

切换模式、开始识别前都会先停掉另一方；离开页面 / 硬件返回 / 取消都会
`cancelSpeechListening()`，不把麦克风留在占用状态。

### 2.4 错误码

| code | 场景 | 用户可见文案（摘要） |
|---|---|---|
| `permission` | 无 `RECORD_AUDIO` | 缺少麦克风权限，请在系统设置中允许 |
| `network` / `network-timeout` | 联网识别但网络不可用 | 可以改用录音保存 |
| `audio` | 麦克风被占用 | 请检查是否被其他应用占用 |
| `speech-timeout` | 一直没开口 | 没有听到声音，请靠近麦克风再说一次 |
| `no-match` | 说了但没识别出 | 没有识别出内容，请再说一次 |
| `busy` | 上一次还没结束 | 语音识别正忙，请稍后再试 |
| `language-unsupported` / `language-unavailable` | 中文离线包缺失 | 提示装离线包或改用录音 |
| `server` / `server-disconnected` / `too-many-requests` | 系统服务异常 | 稍后再试 |
| `cancelled` | 用户取消 | 不弹错误条 |
| `timeout` | 超过 `maxDurationMs` | 请缩短一次说话的长度 |

### 2.5 Android 11+ 包可见性（必读）

只声明权限不够：模块清单必须带

```xml
<queries><intent><action android:name="android.speech.RecognitionService" /></intent></queries>
```

否则 `SpeechRecognizer.isRecognitionAvailable()` 在 Android 11+ 一律返回 false，
表现为「机型明明有语音助手却显示不可用」。

### 2.6 验收方法（真机未执行）

```powershell
cd apps/mobile/android && .\gradlew.bat :speech-recognition:compileDebugKotlin
```

手工清单（**当前无真机，标注 ENVIRONMENT BLOCKED**）：飞行模式下 5 条中文短句、
记录首字延迟与准确率；无 GMS 机型单独记录可用性；联网回退必须出现「经过系统语音服务」提示；
识别中按返回 / 切页后麦克风被释放（状态栏麦克风指示消失）。

## 3. 明确没做

| 项 | 原因 |
|---|---|
| 自动边缘检测 / 自动裁边 | 依赖 ML Kit 或自研 CV，收益不足（见 1.1） |
| OCR / 文字提取 | 独立能力，另行评估 |
| 对已有录音文件补转写 | 系统识别只能实时听麦克风，不读文件；要做得引入本地 ASR 模型 |
| 自带离线语音模型 | APK 体积 + 模型分发成本，与「不新增依赖」冲突 |
| 语音热词 / 标点风格设置 | 系统识别不开放这些参数 |

## 4. 变更记录

- 2026-12-14 首版：S1（四角 + 透视校正）与 S2（系统语音识别）落地，
  记录坐标系约定、拒绝条件、能力矩阵、错误码与验收方法；真机未执行。
- 2026-12-26 采集页「转成文字」能力提示改为实时刷新（`CaptureScreen.tsx`）：进入「转成文字」
  分段时探测；麦克风授权返回后、应用回到前台时重新调用 `getSpeechCapabilities()`，不再沿用
  授权前的旧 `reason`（录音保存可用但转文字提示「缺少麦克风权限」的根因）；识别失败改用
  `lib/voiceDrafting.ts` 的 `classifyVoiceError(error, latest)` 按最新能力区分
  「TaskDock 缺权限」与「系统语音服务缺权限」。回归用例：
  `src/screens/__tests__/captureSpeechPermissionAndTaskFeedback.test.ts`。真机验收（2026-12-26，
  v0.1.32 / vc81，vivo V2323A / Android 16）：撤销麦克风权限后进入「转成文字」显示缺权限提示，
  点麦克风圆钮弹系统权限弹窗，允许后约 1.8s 刷新为「识别结果会经过系统语音服务」（vc79）；已授权
  进入直接显示服务说明（vc81）；麦克风被永久拒绝时点麦克风圆钮弹应用内「需要麦克风权限」（取消 /
  去设置）通过（vc81）。见 `tmp/acceptance/mobile-feedback-fixes-20261226/report.md`。
- 2026-12-26 文档扫描页 `CaptureScanScreen.tsx` 未授权进入时自动弹一次系统相机权限询问；
  系统已标记「不再询问」时弹应用内「需要相机权限」弹窗，可点「去设置」跳系统设置页。该页本轮
  真机未单独走查（单测覆盖）；配对扫码页的同类弹窗已在真机验证，见 `06-pairing.md`。
- 2026-12-26 权限兜底交互整改（同上条同日整改）：不再用原生 `Alert.alert`。系统已标记「不再询问」时
  `CaptureScanScreen.tsx` 直接渲染兜底页：主按钮「返回上一页」、「去系统设置开启相机」为底部文字链；
  可再询问时主按钮「授予相机权限」继续弹系统询问。说一句「转成文字」麦克风永久关闭时弹
  `PermissionSheet`：主操作「先用键盘输入」（切回正文输入）、兜底文字链「去系统设置开启麦克风」。
  回归用例见 `06-pairing.md` 同日条与 `captureSpeechPermissionAndTaskFeedback.test.ts`。
  真机验收（2026-12-26，v0.1.33 / vc82）：说一句「转成文字」麦克风永久拒绝时弹应用自有
  `PermissionSheet`「麦克风权限已关闭」，主按钮「先用键盘输入」可回到正文键盘编辑页（配对页同类
  `PermissionSheet` 与扫码兜底已在 vc82 真机验证）；`CaptureScanScreen` 兜底页与「返回上一页」
  未单独真机走查（单测覆盖）。证据见 `tmp/acceptance/mobile-permission-ux-20261226/report.md`。
- 2026-12-26 文案精简（v0.1.34 / vc83）：拍照/扫描未授权页说明压成一句；转成文字状态与 helper 改短（本机离线提示保留「离线识别 · 仅在本机」，系统识别仍显示「识别结果会经过系统语音服务」）。详见 `03-ui-spec.md` 同日条。
