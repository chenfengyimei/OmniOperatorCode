# Linux 本地容器候选运行手册

仅限独立可信宿主和专用测试机。Docker 引擎访问权属于宿主管理权限，不能交给 SDK 调用方。推荐单独 Linux 虚拟机，关闭宿主目录共享、端口自动转发及 SSH 代理转发。无需在日常开发机上开启 Docker 远程服务。本项目只连接本地 Unix 套接字，容器内没有控制套接字。

## 复现

在 Linux 测试机准备锁定的 Node 24.16.0、pnpm 11.25.0、系统 tar、ldd、Docker CLI 和本机 Linux Docker 引擎。使用受信非 root 测试用户和已授予的引擎访问权限。先核对 Node 发布校验和和引擎版本。构建只使用本地受信 Node 可执行文件和系统动态库，禁止替换为待测项目自带程序。

```sh
pnpm install --frozen-lockfile --ignore-scripts
state=$(mktemp -d)
node scripts/build-isolation-image.mjs > "$state/image.json"
export OMNI_CONTAINER_FIXTURE="$state/image.json"
pnpm run test:isolation
```

重用同一份受保护的清单和不可变镜像 ID 进行复验。执行后核对 `docker ps -a --filter label=omni.attempt` 与测试前清单。若有未决记录先按恢复流程处置。只清理由本次测试创建且已确认归属的镜像和目录。普通跨平台回归在未提供本机候选时会列出跳过的真实用例。Linux 上显式运行 `test:isolation` 缺少清单即失败。

## 限定范围

- `openContainer` 仅供可信宿主注入。传入独占的 0700 暂存目录，内含登记的普通单链接输入文件和独立 `out` 目录。宿主负责建立私有副本并阻止其他进程并发替换，不得直接挂载用户仓库、数据库、凭证目录、设备或宿主家目录。普通密封输入和 WB 1.54 以上的开发候选最多 65,536 个，单个 256 MiB，合计 2 GiB。WB 1.39–1.53 继续按各自兼容锁的 16,384 个、64 MiB 和 512 MiB 上限校验。将返回的输入摘要绑定至策略来源。禁止运行时从网络拉取镜像。
- 仅支持 `node` 运行已登记的 .mjs 文件及 `check` 静态语法检查，工作目录固定，程序参数在脚本名之后。白名单仅提供固定 CI、TZ、LANG 值。只读根、独立 PID 命名空间、禁提权、清空 capabilities、[禁止直接联网](https://docs.docker.com/engine/network/drivers/none/)和[显式容器约束](https://docs.docker.com/reference/cli/docker/container/run/)。只允许向指定输出目录写入。输出始终按不可信数据处理，不直接回写原仓库。
- `ProcessSupervisor` 只接受私有绑定句柄，先阻止新启动再取消。结束报告和停止证据分别核对。拒绝用 Docker 客户端断开作为已停止事实。通过完整容器 ID 与本次标签检查退出、移除及清单无残留。状态未知时保留占用。N14 前不要把进程内记录用于崩溃恢复。

## 资源限制和观测

N11 首个受控组合为 Linux ARM64、systemd、cgroup v2，CPU 限制单位和验收依据见[内核 CPU 带宽](https://docs.kernel.org/admin-guide/cgroup-v2.html)与[引擎资源配置](https://docs.docker.com/engine/containers/resource_constraints/)。使用 [tmpfs](https://docs.docker.com/engine/storage/tmpfs/) 作为私有临时空间。程序不能传递 Docker 选项。

| SB07 | 接受范围 | 生效方式 |
| --- | --- | --- |
| wallMs | 1–3,600,000 | 截止点与请求时长取早，超时停止并核查。开发 Worker 的 Bash 命令最多 3,300,000 ms，容器预算保留停止和回执清理时间 |
| concurrent | 单个候选 1 | 创建时占用，停止并确认清理后归还。多目标另由宿主物理池计数 |
| outputBytes | 1–8388608 | stdout 与 stderr 共同按字节计数，超出即停止，不向调用者返回原始流 |
| cpuMs | 10–1000 | 每秒分配的 CPU 毫秒。每 100 毫秒调度周期配额为该数乘 100 微秒，整组共享，超额节流 |
| memoryBytes | 普通 32–256 MiB，受管开发 32 MiB–8 GiB，4 KiB 对齐 | 受管开发整组内存上限，禁额外交换，内存终止记 LIMIT |
| processes | 普通 8–64，受管开发 8–512 | 整组任务上限，包含线程，达到上限拒绝新增。创建时核对 nofile 软硬限制 |
| scratchBytes | 4 KiB–4 GiB，4 KiB 对齐 | 受管开发每容器私有 /tmp，写满返回空间不足。普通容器继续使用 16 MiB 探测值，独立输出卷另计，受管开发的候选状态文件最大 2 GiB |

后四项省略时容器使用普通容器的最大值，不满足范围时拒绝派发。必要能力经探测和实际启动配置复核。`ResourcePool` 对明示的物理容量按最坏请求占用做准入，仅监测及未提供强制能力的项目拒绝。已配置的量必须在传入策略中显式固定。停止只释放物理容量，未知写目标的逻辑阻塞仍由恢复流程维持。

SB11 的 `usage.cpuMs` 是采集到的累计 CPU 时间。内存与任务数取样本期间控制组峰值，临时用量仅在宿主可读取隔离挂载信息时报告。采样周期 20 毫秒，短命进程或访问受限时省略对应数据。不得把采样结果作最终账单、精确峰值或强制限制证明。没有为整个执行定义累计 CPU 硬截止，部署方不得把此需求解释成周期带宽。

## 受控 HTTPS

N12 · 宿主把独立网关及可信控制端点的探测交给 `GatewayBinding`，配置身份纳入后端指纹。未装配时根本不公布网关能力。默认断网。`openGateway` 绑定本次 SB01、完整 SB03 和取消信号，接收已批准的精确路由 ID。首版只放行固定 HTTPS GET 或 HEAD。采用[目标白名单](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。宿主设置域名及允许 IPv4，全量解析结果均须允许。默认拒绝保留、内部和本地范围。仅测试装配可显式固定 .test 域、回环地址和临时测试信任源。

每跳重新复核时限、解析、地址和审计。连接只用选定 IP，保留原主机名进行 [TLS 身份验证](https://nodejs.org/docs/latest-v24.x/api/tls.html#tlscheckserveridentityhostname-cert)，核对实际远端地址与端口后才发送。不继承代理、Cookie 或请求头，不自动跟随重定向。仅接受另一个已登记路由的精确地址或同源绝对路径，最多四跳。响应限制 16 KiB，拒绝压缩、升级和无效 UTF-8。关闭或撤权即终止请求，并阻止重新使用通道。

Linux 容器始终保持无外部网卡。在获准网关模式下，工作负载通过标准输出首行 `OMNI-HTTPS 路由编号` 申请一次读取。宿主只解析有界首行，成功后从标准输入返回一行包含 `status`、`body` 的 JSON 并关闭输入。原始输出不写日志，拒绝时终止。普通 SDK 不接收原始套接字或网关实例。

## 测试凭证代理

N13 · 宿主将 `SecretStore` 注入 `substitutionPort`，工作负载及配置只持有 SB09 引用。`CredentialBroker.bind` 绑定空间、工作区目标、完整 HTTPS 路由、有效期与严格递增的修订。轮换或 `revoke` 使旧引用和在途请求立即失效，旧修订不能重新绑定。重新启动时从受信来源重新装配当前有效版本，默认无有效凭证。凭证源应在版本无效或密钥撤销时拒绝读取。

受信网关锁定解析地址并审计后，代理复核本次尝试与策略，TLS 连接通过身份和端点复核才从受信来源取该版本的测试值，附加 Bearer 头。凭证请求不跟随重定向，成功只返回 2xx 状态和空正文。禁止记录原始请求、异常、响应头、正文和请求头。代理失效需停止通道，对已发送的请求另行核查。未配置受信代用能力探测时，不得公布 broker 能力。

## 独占环境登记与崩溃处置

N14 · 给 `openJournal` 提供独立私有目录，POSIX 要求本用户拥有且组和其他用户无权限，Windows 由宿主配置等效 ACL。必须与工作区、临时池、内核库隔离。首次建库创建专用 `sandbox-journal.sqlite`，只认固定应用标识及格式 1。默认回滚日志、独占及 FULL 同步。连接独占，禁止共享，停止新受理并清理完毕后关闭。

1. 新宿主使用唯一启动号打开 `RecoveryLog`，按序核对登记、修订与摘要。旧代次的环境先 `recover`，再受理新任务。启动代次不能复用。
2. 同步保存创建意图、真实环境编号、运行意图、实际结果、最终停止证明。每步只追加一条合法迁移，结果确认后不能因清理改写。流量审计仅记录已登记执行的标识、路由编号、决策和时间。无效记录、证据错配或写入失败不得继续派发。
3. 重启时使用 `containerInspector` 复核引擎、镜像、后端、尝试、容器标签、名称和完整 ID。丢失创建回执时按完整尝试摘要查找。迟到证明不能释放新环境。缺失、失效或矛盾时记录 held，保留占用并继续核查，禁止仅凭 PID 清理。确认停止且已删除后才登记停止摘要。
4. 未证明运行前只按无效果取消处理。已持久化运行意图而结果缺失，按可能已生效处理。已停止仍未知的环境进入 review，继续阻塞该物理目标。只有上层有权持有者可核查实际效果并另行结算，禁止修改历史登记绕过阻塞。其他物理目标可继续。数据库损坏时保留原件和旁文件，停止该库新受理，不自动重建。

`pnpm run test:recovery` 使用独立子进程及临时数据库。Linux 提供前述镜像清单才执行容器故障切点，跳过项单独计数。
