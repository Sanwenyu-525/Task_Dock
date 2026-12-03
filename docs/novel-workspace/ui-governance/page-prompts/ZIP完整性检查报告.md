# ZIP 完整性检查报告

- 检查日期：2026-12-03
- 交付包：`docs/novel-workspace/ui-governance/page-prompts/小说页面UI任务书-17份-20261203.zip`
- 包大小：147,647 字节
- ZIP SHA256：`C6D6A836F3027E5C2A0738592C245DF22346A8F8F1F2DFB902CC8659AD013F32`
- 结论：**恰好 17 个 Markdown 成员，无目录项、无多余文件；解压后与归档目录逐文件 SHA256 一致（不一致数 0）**

## 一、成员清单

| # | 成员路径 | 原始大小（字节） |
|---|---|---:|
| 1 | 01_项目管理页面.md | 25,032 |
| 2 | 02_场景规划页面.md | 22,192 |
| 3 | 03_版本管理页面.md | 23,191 |
| 4 | 04_修订与审校页面.md | 20,106 |
| 5 | 05_连续性检查页面.md | 19,268 |
| 6 | 06_故事规划页面.md | 20,443 |
| 7 | 07_故事时间线页面.md | 29,963 |
| 8 | 08_人物档案页面.md | 24,298 |
| 9 | 09_人物弧光页面.md | 26,886 |
| 10 | 10_世界观资料页面.md | 16,045 |
| 11 | 11_设定关系图谱页面.md | 16,937 |
| 12 | 12_伏笔与线索页面.md | 16,066 |
| 13 | 13_写作事项页面.md | 16,080 |
| 14 | 14_任务关联页面.md | 15,186 |
| 15 | 15_出版与交付页面.md | 14,648 |
| 16 | 16_项目推进页面.md | 13,805 |
| 17 | 17_项目设置页面.md | 14,684 |

成员均为相对根路径的扁平文件名，不含子目录，不含 README / 矩阵 / 报告等治理文档（这些只在仓库目录内维护）。

## 二、完整性检查步骤与结果

| 步骤 | 命令 / 方法 | 结果 |
|---|---|---|
| 打包 | `System.IO.Compression.ZipFile` 以 Create 模式写入 17 个文件 | 成功，无跳过项 |
| 成员数 | `ZipArchive.Entries.Count` | 17 |
| 目录项 | 遍历成员路径检查 `/` 与 `\` | 0 |
| 解压 | `Expand-Archive` 到 `tmp/novel-docs-governance/unzip-check` | 成功 |
| 解压文件数 | 统计 `*.md` | 17 |
| 解压子目录数 | 统计目录 | 0 |
| 内容一致性 | 解压文件与 `page-prompts/` 同名文件逐份 SHA256 比对 | 不一致 0 |
| 可读性 | 全部成员为 UTF-8 Markdown，首行为一级标题 | 17/17 通过 |

## 三、源目录一致性

- 归档目录 `docs/novel-workspace/ui-governance/page-prompts/` 17 份与源目录 `小说工作空间/` 17 份逐份 SHA256 比对：不一致 0。
- 源目录仅保留 17 份 `.md`，无残留临时文件；归档目录额外保留 6 份治理文档与 1 个 ZIP（不进入压缩包）。

## 四、复现命令

```powershell
cd D:\Develop\task_dock
$zip = 'docs/novel-workspace/ui-governance/page-prompts/小说页面UI任务书-17份-20261203.zip'
$tmp = 'tmp/novel-docs-governance/unzip-check'
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
Expand-Archive -LiteralPath $zip -DestinationPath $tmp
(Get-ChildItem $tmp -Filter *.md).Count   # 预期 17
(Get-ChildItem $tmp -Directory).Count     # 预期 0
```

## 五、边界与说明

- ZIP 未包含 `README.md`、`源码事实核对矩阵.md`、`跨Profile兼容矩阵.md`、`修订记录.md`、`格式检查报告.md`、`ZIP完整性检查报告.md`、`交付清单.md`，因此压缩包成员数严格等于 17；治理文档随仓库目录交付。
- 未对 ZIP 做加密、签名或跨平台解压（Linux `unzip`）验证；仅在本机 PowerShell 7 + .NET `System.IO.Compression` 下解压核验。
- 未在压缩包内附加校验和清单，哈希以本报告为准。
