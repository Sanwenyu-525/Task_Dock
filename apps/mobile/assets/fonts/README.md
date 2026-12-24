# 小说阅读内嵌字体

四款字体均为 SIL Open Font License 1.1（OFL-1.1）开源字体，随 Android 安装包内置，只用于阅读页正文字体切换，不修改字体文件本身。

| 选项 | 文件 | 字体 | 来源与版本 | 许可证 |
| --- | --- | --- | --- | --- |
| 宋体 | `NotoSerifSC.otf` | Noto Serif CJK SC Regular | [notofonts/noto-cjk](https://github.com/notofonts/noto-cjk) `Serif/OTF/SimplifiedChinese/NotoSerifCJKsc-Regular.otf` | `licenses/NotoSerifSC-OFL.txt` |
| 黑体 | `NotoSansSC.otf` | Noto Sans CJK SC Regular | [notofonts/noto-cjk](https://github.com/notofonts/noto-cjk) `Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf` | `licenses/NotoSansSC-OFL.txt` |
| 楷体 | `LXGWWenKaiGB.ttf` | LXGW WenKai GB Regular | [lxgw/LxgwWenKaiGB](https://github.com/lxgw/LxgwWenKaiGB) `v1.530` | `licenses/LXGWWenKaiGB-OFL.txt` |
| 仿宋 | `ZhuqueFangsong.ttf` | Zhuque Fangsong Regular | [TrionesType/zhuque](https://github.com/TrionesType/zhuque) `v0.212` | `licenses/ZhuqueFangsong-OFL.txt` |

- 文件总大小约 76 MB（未子集化，保证生僻字与完整简体字表可用；如后续要压缩安装包，需要单独评估子集化与缺字回退）。
- Android 端由 `plugins/withNovelFonts.js` 在 `expo prebuild` 时把字体复制到 `android/app/src/main/assets/fonts/`，运行时不联网、不下载字体。
- 未使用字体的保留字体名（Reserved Font Name）发布修改版；随包附上 OFL 原文以便分发合规。