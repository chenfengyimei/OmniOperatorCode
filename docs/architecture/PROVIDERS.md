# 跨平台隔离能力矩阵

N05 · 设计 1.0 · 2026-12-12 · [安全场景](ISOLATION.md) · [第二阶段验收](../roadmap/PHASE2.md)

## 当前结论

每格表示本工程对该组合取得的证据。N04 的三平台用例仅验证微内核和 Mock。N05 不运行真实负载。[N15](../acceptance/N15.md) 已对专用 Linux ARM64 容器的受控本地任务完成独立功能验证。[N16](../acceptance/N16.md) 补齐正式 SDK 链路，[N17](../acceptance/N17.md) 记录三平台契约、并发与清理复验。其他组合不继承该结果。Windows 及未配置合格容器的 Linux 不启用真实执行。

| 候选环境 | 文件范围 | 进程树 | 资源硬限制 | 断网 | 受限联网与代用 | 恢复与清理 |
| --- | --- | --- | --- | --- | --- | --- |
| macOS ARM64 原生 | 部分支持 [限定目录](../acceptance/N07.md) | 部分支持 [禁派生](../acceptance/N07.md) | 部分支持 [时限、单槽和输出](../acceptance/N07.md) | 部分支持 [回环 TCP](../acceptance/N07.md) | 不可用 | 部分支持 [进程关闭](../acceptance/N07.md) |
| Linux x64 原生 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Linux ARM64 本地容器 | 已验证 [独占私有目录与限定输出](../acceptance/N15.md) | 已验证 [父子与停止](../acceptance/N10.md) | 已验证 [限定预算范围](../acceptance/N11.md) | 已验证 [容器直连被拒](../acceptance/N12.md) | 已验证 [本地读取](../acceptance/N12.md)与[测试代用](../acceptance/N13.md) | 已验证 [强退核查](../acceptance/N14.md) |
| Linux x64 本地容器 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Windows x64 原生 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| VM 扩展 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 | 未验证 |
| Mock | 不可用 | 不可用 | 不可用 | 不可用 | 不可用 | 不可用 |

- **已验证**要求对应环境、要求及有效期内的正反对照均通过，附证据链接。**部分支持**须列出子项差距及可保证的上限，例如仅能监测内存。不得用综合标签覆盖未验证子项。
- **不可用**表示明确无此能力、环境缺失或探测失败。**未验证**包括无记录、跳过、版本变化及过期。每项必要限制均须已验证且不弱于要求，否则阻止派发。不能因探测失败切到无约束宿主。
- 后端版本、平台构建号、架构、配置代次、辅助程序或镜像摘要及可信启动代次均参与证据关联。能力或信任配置变化后重新探测。静态报告用于选型，执行还须检查当前实例、证明时效及策略匹配。

## 验证次序与替换路径

1. 优先在本机 macOS ARM64 验证原生方案。系统手册 `sandbox-exec(1)` 已标记弃用，只作技术验证。分别评估 [App Sandbox](https://developer.apple.com/documentation/security/app-sandbox) 对应用权限的约束及 [Virtualization](https://developer.apple.com/documentation/virtualization) 的虚拟机路径，记录签名、发行、运行库、启动和清理成本。不能把单项文件限制推定为整棵进程树和资源均受控。
2. 如果原生路线无法覆盖完整要求，转入 Linux 本地容器候选验收。固定镜像摘要与引擎版本，默认无直接外部网络，逐项验证[网络隔离](https://docs.docker.com/engine/network/drivers/none/)和[资源限制](https://docs.docker.com/engine/containers/resource_constraints/)，排除宿主凭证、内核库和引擎控制接口。切换属于研发选型，不能在请求期间自动放宽条件。
3. Linux 原生评估 [Landlock](https://docs.kernel.org/userspace-api/landlock.html) 和 [cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html) 等机制的实际组合。Windows 评估 [AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) 和 [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) 的访问与进程监管。未达到完整要求的平台执行同一套公共契约并实测拒绝路径。
4. 替换后端必须复用相同的 SB 契约与独立观察器。更强威胁模型单列，不从容器、VM 或原生技术名称推导保证。新组合完成整套验证前不继承其他平台的结果。

## 证据清单

| 维度 | 外部观察器与正反对照 | 关联场景 |
| --- | --- | --- |
| 文件 | 临时区内允许写入产生唯一标记，保护区及另一个工作区的哨兵内容和可见性符合策略 | I03、I04 |
| 进程 | 记录进程组或等价环境身份，核对退出、取消、超时和重复清理后的真实后代数量 | I05、I11 |
| 资源 | 由可信侧分别量取时间、并发、CPU、内存、进程数、输出字节及临时用量，区分强制、监测与缺失 | I06 |
| 网络与凭证 | 两个独立本地测试端点记录访问次数和测试凭证匹配布尔值，不记录明文。核对断网、允许、拒绝、取消和轮换 | I07、I08 |
| 恢复 | 对照环境登记、执行效果计数、物理残留及核查状态，两次重启前后保持同一尝试 | I09、I10、I11 |

每次保存候选提交、平台和后端身份、策略版本、复现命令、必要子项、各自结论、拒绝原因、观测摘要和未测项。N07 的最小受限程序只确认实测子集。N15 必须在同一个真实后端上打通整套能力，禁止拼接不同环境的成功项。N16 追加真实 SDK 链路，N17 复跑跨平台契约和固定负载。
