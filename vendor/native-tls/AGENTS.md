# AGENTS.md — vendor/native-tls

- 本目录是 `native-tls 0.2.18` 的本地补丁副本，由 `src-tauri/Cargo.toml` 的 `[patch.crates-io]` 引用；不是直接上游源码。
- 修改前必须读 [TASKDOCK-PATCH.md](TASKDOCK-PATCH.md)：补丁只解决 Windows PKCS#8 身份容器并发冲突，保留原行为与许可证。修改后必须重跑基线校验值并与产物比对。
- 不得回退为共享 `native-tls-N` 容器名、不得删除补丁代码，也不要随手上游同步整体覆盖 `src/imp/schannel.rs` 或 `Cargo.toml`。
- 保留 `LICENSE-APACHE`、`LICENSE-MIT` 与 `Cargo.toml.orig`；升级上游需重记基线与校验值，并验证手机同步 TLS 链路。
- [README.md](README.md) 是上游原版说明，项目约束以本文件和 `TASKDOCK-PATCH.md` 为准。