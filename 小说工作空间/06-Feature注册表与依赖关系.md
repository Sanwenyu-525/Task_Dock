# 06. Feature 注册表与依赖关系

## 1. 登记原则

本文件中的新编号先标记为 `PROPOSED`。只有主 Agent 检查现有
`docs/features/files-workspace.md`
全量编号并完成冲突核对后，才能正式登记。

既有编号必须保留：

-   `FW-SYS-001` 系统集成命令
-   `FW-SYS-002` 右键与系统操作菜单
-   `FW-ARCHIVE-001` 压缩与解压

## 2. 既有 Feature 校准

  -----------------------------------------------------------------------------------------------------------------------------------------
  Feature                 当前文档状态            校准建议
  ----------------------- ----------------------- -----------------------------------------------------------------------------------------
  FW-SYS-001              PARTIAL                 保留 PARTIAL；源码已接入 Open With、属性页、终端；历史 Dev PASS 不等于当前 Release PASS

  FW-SYS-002              PARTIAL                 保留
                                                  PARTIAL；修正文档中已过时的"打开方式/终端/原生属性缺失"描述，按当前菜单源码重算剩余缺口

  FW-ARCHIVE-001          PLANNED / P2            保留原 ID；按本文 ZIP 安全契约细化
  -----------------------------------------------------------------------------------------------------------------------------------------

## 3. 新增提案

  --------------------------------------------------------------------------------------------------------------------------
  ID               功能                                    优先级 初始状态      依赖
  ---------------- ---------------------------- ----------------- ------------- --------------------------------------------
  FW-WIN-001       Windows Known Folders                       P1 PROPOSED      现有导航

  FW-WIN-002       统一 Volume Catalog                         P1 PROPOSED      现有
                                                                                `volume.rs`、`resource_cleanup/volumes.rs`

  FW-WIN-003       卷详情与容量 UI                             P1 PROPOSED      FW-WIN-002

  FW-WIN-004       安全文件属性修改                            P1 PROPOSED      现有 FsStat、路径校验、操作报告

  FW-WIN-005       文件夹大小分析                              P2 PROPOSED      任务队列、目录遍历预算

  FW-VIEW-001      分组与详细信息列增强                        P1 PROPOSED      现有 FileList、布局持久化、虚拟化

  FW-CLIP-002      文件工作区复制到系统剪贴板                  P1 PROPOSED      现有 clipboard platform / CF_HDROP

  FW-NET-001       网络驱动器映射与断开                        P2 PROPOSED      Volume Catalog、Windows 凭据 UI

  FW-DEV-001       外接设备安全弹出                            P2 PROPOSED      Volume Catalog、设备映射

  FW-SHELL-001     可选 Windows Shell                          P3 PROPOSED      COM STA、消息泵、Shell adapter
                   原生更多菜单                                                 

  FW-ARCHIVE-001   ZIP 创建、预览与解压                        P2 PLANNED       现有 fsops / 任务报告 / 操作预演
  --------------------------------------------------------------------------------------------------------------------------

## 4. Feature 验收标准

### FW-WIN-001 Known Folders

-   不使用用户目录字符串拼接作为唯一实现。
-   正确识别被重定向的桌面/文档/下载目录。
-   缺失/无权访问时显示明确状态，不自动创建。
-   Windows 非英文用户名、中文路径和 OneDrive 场景通过原生测试。

### FW-WIN-002 Volume Catalog

-   Volume GUID 是首选稳定 ID。
-   一个卷可映射多个盘符和挂载目录。
-   容量不可读时为 null。
-   网络卷超时不会阻塞其他卷。
-   重复刷新不会创建无界探测线程。
-   resource_cleanup 与文件工作区使用一致的卷事实源。

### FW-WIN-003 卷详情

-   显示卷标、类型、文件系统、总量、可用量、状态。
-   不把当前数据目录卷错误标成系统盘。
-   缓存过期和刷新失败可区分。
-   无介质光驱和离线网络盘不误报容量。

### FW-WIN-004 属性修改

-   首批仅 readonly / hidden / archive。
-   保留其他属性位。
-   受保护目录拒绝。
-   批量逐项报告。
-   权限不足和部分成功可见。
-   不混淆文件属性和 ACL。

### FW-WIN-005 文件夹大小

-   后台执行、可取消、有深度和条目预算。
-   不跟随 reparse point。
-   不完整结果明确标记 `complete=false`。
-   不自动扫描每个文件夹。

### FW-VIEW-001 分组与列

-   分组与排序分离。
-   25k 条目回归不破坏虚拟化。
-   列配置持久化兼容旧布局。
-   搜索、分页、监听刷新后分组稳定。

### FW-CLIP-002 系统剪贴板导出

-   输出真实 CF_HDROP。
-   不写剪切标记。
-   不改变内部 Ctrl+C/X。
-   与 Explorer、其他 Windows 文件管理器互通。
-   路径不进入诊断日志。

### FW-NET-001 网络驱动器

-   合法盘符和 UNC 校验。
-   不保存明文凭据。
-   映射/断开返回稳定状态。
-   断连和忙碌状态不阻塞其他卷。

### FW-DEV-001 安全弹出

-   只对确认支持的设备提供动作。
-   系统 veto 时不显示成功。
-   不强制结束占用进程。
-   弹出后刷新卷目录并处理失效路径。

### FW-ARCHIVE-001 ZIP

-   创建、预览、解压均有任务报告。
-   Zip Slip、解压炸弹、路径冲突、非法 Windows 名称测试通过。
-   不跟随 symlink/reparse。
-   不静默覆盖。
-   依赖引入经授权。

## 5. 依赖关系

``` mermaid
flowchart TD
  K["FW-WIN-001 Known Folders"]
  V["FW-WIN-002 Volume Catalog"]
  VD["FW-WIN-003 Volume Details"]
  A["FW-WIN-004 Attribute Edit"]
  F["FW-VIEW-001 Grouping / Columns"]
  C["FW-CLIP-002 System Clipboard Export"]
  N["FW-NET-001 Network Drive"]
  E["FW-DEV-001 Safe Eject"]
  Z["FW-ARCHIVE-001 ZIP"]
  S["FW-SHELL-001 Native Shell Menu"]

  V --> VD
  V --> N
  V --> E
  K --> F
  A --> F
  C --> S
  V --> S
```

## 6. 不纳入近期 Feature

-   完整替代 Windows Explorer。
-   文件系统驱动或虚拟文件系统。
-   自研 Windows 文件关联注册中心。
-   全量 ACL 权限编辑器。
-   自研云盘同步。
-   不受限的后台全盘索引。
-   第一阶段支持所有压缩格式和密码管理。
