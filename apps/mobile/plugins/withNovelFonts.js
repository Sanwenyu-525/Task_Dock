// 把阅读页的四款开源字体从 assets/fonts 复制进 Android assets/fonts。
// Android 端 React Native 按 `fonts/<fontFamily>.ttf|otf` 查找内嵌字体；
// android/ 是 prebuild 生成目录不入库，因此由本插件在每次 prebuild 时幂等复制。
const { withDangerousMod } = require("@expo/config-plugins");
const fs = require("fs");
const path = require("path");

const FONT_FILES = [
  "NotoSerifSC.otf",
  "NotoSansSC.otf",
  "LXGWWenKaiGB.ttf",
  "ZhuqueFangsong.ttf",
];

const LICENSE_FILES = [
  "NotoSerifSC-OFL.txt",
  "NotoSansSC-OFL.txt",
  "LXGWWenKaiGB-OFL.txt",
  "ZhuqueFangsong-OFL.txt",
];

module.exports = function withNovelFonts(config) {
  return withDangerousMod(config, [
    "android",
    async (next) => {
      const sourceRoot = path.join(next.modRequest.projectRoot, "assets", "fonts");
      const destRoot = path.join(
        next.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "assets",
        "fonts",
      );
      fs.mkdirSync(destRoot, { recursive: true });
      for (const file of FONT_FILES) {
        const source = path.join(sourceRoot, file);
        if (!fs.existsSync(source)) {
          throw new Error(`withNovelFonts: 缺少字体文件 assets/fonts/${file}`);
        }
        fs.copyFileSync(source, path.join(destRoot, file));
      }
      const licenseDest = path.join(destRoot, "licenses");
      fs.mkdirSync(licenseDest, { recursive: true });
      for (const file of LICENSE_FILES) {
        const source = path.join(sourceRoot, "licenses", file);
        if (fs.existsSync(source)) {
          fs.copyFileSync(source, path.join(licenseDest, file));
        }
      }
      return next;
    },
  ]);
};