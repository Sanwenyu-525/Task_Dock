# Task Dock Windows PKCS#8 身份补丁

基线：crates.io `native-tls 0.2.18`；原包校验值
`465500e14ea162429d264d44189adc38b199b62b1c21eea9f69e4b73cb03bbf2`。
保留原 MIT / Apache-2.0 许可证；除 Windows `src/imp/schannel.rs` 与对应
`windows-sys` 直接依赖外，其余运行时源码沿用原包。

原 `from_pkcs8` 使用仅进程计数的 `native-tls-N` 用户密钥容器。多个进程会打开
同名容器并导入不同私钥，导致证书 SPKI 不变而握手签名失效。本补丁使用系统随机数
生成每个身份独立的容器名，只通过 `CRYPT_NEWKEYSET` 创建，绝不打开已有同名容器。

创建阶段使用局部 guard；成功创建后才标记归属，导入或绑定失败时关闭 provider 后
删除该自有容器。成功身份通过 `Arc` 向 connector、acceptor、未完成握手及连接传递
所有权。证书/连接字段先析构，最后一个 guard 再调用 `CRYPT_DELETEKEYSET`。
不删除或枚举旧版 `native-tls-N`，不修改证书文件、私钥文件、协议版本或信任校验。

匿名 `CRYPT_VERIFYCONTEXT` + `CERT_KEY_CONTEXT` 候选已在本宿主实测，
Schannel 返回 `SEC_E_NO_CREDENTIALS`，因此使用可重获的独立具名凭据。
PKCS#12 原入口保持上游行为；本项目移动服务继续使用 PKCS#8 原有入口。

依据：[上游 Windows 实现](https://docs.rs/crate/native-tls/0.2.18/source/src/imp/schannel.rs)、
[CryptAcquireContextW](https://learn.microsoft.com/en-us/windows/win32/api/wincrypt/nf-wincrypt-cryptacquirecontextw)。
