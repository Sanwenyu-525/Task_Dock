// Release 构建治理：混淆开关、正式签名入口与本地 Expo 模块的 R8 keep 规则。
//
// 为什么用 config plugin 而不是手改 android/：
// `android/` 是 `expo prebuild` 生成物且不入库，prebuild 会整目录重建；
// 只有 config plugin 能在每次生成时稳定写回同样的配置。
//
// 两类产物必须分开：
// 1. 内部调试安装包（默认）：`android.enableMinifyInReleaseBuilds=false`，
//    R8 不做类重命名，日志/崩溃栈可读，与历史交付包（vc58 起）一致；
// 2. 正式 Release：显式传入 `-Pandroid.enableMinifyInReleaseBuilds=true` 才开混淆，
//    且必须配置四项签名环境变量（见 docs/mobile/05-build.md）；
//    未配置时退回 debug 签名，只能用于内部安装，不得对外发布。
//
// 正式密钥永不入库：这里只读取环境变量，不写任何 storePassword/路径字面量。
const fs = require("fs");
const path = require("path");
const {
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
} = require("@expo/config-plugins");

const KEEP_MARKER = "TaskDock local Expo modules (R8 keep rules)";
const KEEP_RULES = `
# ${KEEP_MARKER}
# 本地 Expo 模块通过反射按类名查找（ModuleDefinition 的 Name 映射），R8 重命名后
# 会出现「找不到原生模块」或签名方法被裁剪。以下规则只保留本地模块与 Expo 模块基类，
# 不影响第三方库自身的 consumer rules。
-keep class expo.modules.securehttp.** { *; }
-keep class dev.taskdock.modules.** { *; }
-keep class expo.modules.kotlin.** { *; }
-keepclassmembers class * extends expo.modules.kotlin.modules.Module { *; }
-keepclassmembers class * implements expo.modules.kotlin.modules.Module { *; }
`.trim();

function setGradleProperty(properties, key, value) {
  const existing = properties.find((item) => item.type === "property" && item.key === key);
  if (existing) existing.value = value;
  else properties.push({ type: "property", key, value });
}

/** 内部调试包默认不混淆；正式包在命令行显式覆盖。 */
function withInternalBuildDefaults(config) {
  return withGradleProperties(config, (cfg) => {
    setGradleProperty(cfg.modResults, "android.enableMinifyInReleaseBuilds", "false");
    return cfg;
  });
}

/**
 * 正式签名入口。
 *
 * - `TASKDOCK_UPLOAD_STORE_FILE` 等四个环境变量存在 → 使用 release signingConfig；
 * - 不存在 → 退回 debug 签名（内部安装包），构建日志与文档都明确标注；
 * - 不在仓库里生成密钥、不写死口令。
 */
function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    let contents = cfg.modResults.contents;
    if (contents.includes("TASKDOCK_UPLOAD_STORE_FILE")) return cfg;

    // 先把 buildTypes.release 的 debug 签名改成条件表达式（此时文件里只有这一处
    // `signingConfig signingConfigs.debug`），再插入 release signingConfig，
    // 避免新插入的 `release {` 被正则误当成 buildType。
    contents = contents.replace(
      /(\n\s*release \{\n)([\s\S]*?)(\n\s*signingConfig signingConfigs\.debug)/,
      (_match, head, body) =>
        `${head}${body}\n            // 正式密钥缺失时退回 debug 签名：仅内部安装，不得作为发布件。\n            signingConfig System.getenv("TASKDOCK_UPLOAD_STORE_FILE") ? signingConfigs.release : signingConfigs.debug`,
    );

    const releaseSigning = `
        release {
            // 正式发布签名：只从环境变量读取；未配置时不接触任何 storeFile，
            // 避免 Gradle 在 configuration 阶段因 null 路径直接失败。
            if (System.getenv("TASKDOCK_UPLOAD_STORE_FILE")) {
                storeFile file(System.getenv("TASKDOCK_UPLOAD_STORE_FILE"))
                storePassword System.getenv("TASKDOCK_UPLOAD_STORE_PASSWORD")
                keyAlias System.getenv("TASKDOCK_UPLOAD_KEY_ALIAS")
                keyPassword System.getenv("TASKDOCK_UPLOAD_KEY_PASSWORD")
            }
        }`;

    // 插到 debug signingConfig 的右花括号之后（生成模板结构固定）。
    contents = contents.replace(
      /(signingConfigs \{\s*\n\s*debug \{[\s\S]*?\n\s*\}\n)/,
      (match) => `${match}${releaseSigning}\n`,
    );

    cfg.modResults.contents = contents;
    return cfg;
  });
}

/** 给生成的 proguard-rules.pro 追加本地模块 keep 规则（幂等）。 */
function withLocalModuleKeepRules(config) {
  return withDangerousMod(config, [
    "android",
    (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, "app", "proguard-rules.pro");
      if (!fs.existsSync(file)) return cfg;
      const current = fs.readFileSync(file, "utf8");
      if (current.includes(KEEP_MARKER)) return cfg;
      fs.writeFileSync(file, `${current.trimEnd()}\n\n${KEEP_RULES}\n`, "utf8");
      return cfg;
    },
  ]);
}

module.exports = function withReleaseBuildConfig(config) {
  config = withInternalBuildDefaults(config);
  config = withReleaseSigning(config);
  config = withLocalModuleKeepRules(config);
  return config;
};
