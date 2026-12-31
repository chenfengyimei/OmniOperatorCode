# OmniOperatorCode · 本地开发预览

按系统架构选择发布包，核对旁附 sha256 后，将整个包解压到用户私有目录。将其中 bin 加入 PATH。保留 lib 与 bin 的相对位置。预览版使用随包 Node，数据目录由系统用户决定。首次使用可以先设置专用的绝对路径 OMNICODE_HOME，放在项目之外，仅允许当前用户访问。

```sh
omnicode version
omnicode doctor
omnicode init .
omnicode project status
omnicode project trust
omnicode project scan
omnicode project files
```

只有在确认项目物理目录后才信任它。扫描保存相对路径、大小和摘要，跳过隐藏目录、依赖、链接及常见敏感文件。目录身份变化后停止使用旧项目。

## 先验包，再配置真实项目

从空目录解压。macOS、Linux 运行 `./verify --record`，Windows x64 双击 `Verify.cmd`。Windows 上解压到本地 NTFS 短路径。无人值守可执行 `cmd.exe /d /c Verify.cmd --unattended`，或用 `bin\node.exe verify.mjs --record`。报告 `acceptance.json` 记录平台、版本、时间、清单摘要、文件数量、检查名和结果。Windows 额外标注 WSL 启动器是否存在，不启动发行环境。再次运行时保留旧记录。验证器在临时用户目录内验证清单、临时安装和卸载、守护进程独占、SDK、命令行、中文路径、硬链接拒绝、回环 API、模拟模型和两次重启。失败时按 `failedCheck` 定位，保持第一份结果。它不会访问外部模型、远端 Git 或用户容器。需要看到 `status` 为 `passed`，其他专项的 `not-run` 保持原义。

开发端可在仓库根运行 `pnpm run product:check-report /可信解压目录/manifest.json /接收目录/acceptance.json`。取自本机已确认校验和的原始包清单与回传报告独立保存。退出码 0 表示自检记录完整且通过，1 表示设备报告失败，2 表示报告不完整、无效或属于不同构建。原始报告应原样传回。该命令核对清单和记录一致性，不能鉴定报告来源，也不会把回环验证提升为真机、真实模型或真实隔离验收。

可直接从解压目录启动 `./bin/omnicode` 或 `.\bin\omnicode.cmd`。若要固定安装路径，选择一个新的绝对路径，父目录必须存在且仅由当前用户管理。安装、升级、回滚和卸载前请先停止当前用户的 Daemon。若使用独立用户目录，请在同一个终端中设置同一份 `OMNICODE_HOME`，避免选择错误的用户档案。以下操作在要使用的已核验分发包根目录执行。Windows 用随包的 `.\bin\node.exe` 并将路径参数替换为本机绝对路径。

```sh
./bin/node manage.mjs install "$HOME/OmniCode"
"$HOME/OmniCode/bin/omnicode" version
# 后续在新版解压目录执行升级
./bin/node manage.mjs upgrade "$HOME/OmniCode"
# 有旧版本时可以切回
./bin/node manage.mjs rollback "$HOME/OmniCode"
# 移出启动位置并显示保留位置
./bin/node manage.mjs uninstall "$HOME/OmniCode"
```

管理程序持有当前档案的 Daemon 独占锁。若另有档案共用程序目录，操作者须一并停机。锁冲突时拒绝变更。相同清单重复升级不切换版本。新内容先复制到私有临时目录，逐文件核验后实际运行候选的 `--version`，成功才原子替换 installation.json。候选损坏或协议不兼容时保留原指针。程序切换保留原活动数据库格式。离线历史归档可以从 V1 迁移到 V2，见下文。程序卸载保留改名后的程序目录和独立用户状态，确认无保留需要后再清理。校验和用于发现损坏，分发来源仍需可信。本版没有签名更新通道，不会自动修改登录项或 shell 配置。

## 用户状态与首次打开

默认使用当前用户的 `Library/Application Support/OmniOperatorCode`、`%LOCALAPPDATA%\OmniOperatorCode` 或 `$XDG_STATE_HOME/OmniOperatorCode`。Linux 未配置 XDG 时使用 `~/.local/state` 作为父目录。设置 `OMNICODE_HOME` 可独立运行另一个用户目录。它必须与项目目录、程序安装目录分离。在 Unix 上用 0700，Windows 上选仅本人可访问的本地目录。禁止放在共享盘中。

`omnicode setup` 引导确认目录。进程按需启动，`daemon status` 只读探测。更换凭证或程序前用 `daemon stop`，重新启动时核对 `doctor` 和 `project inspect`。用户状态含本机身份、项目登记、会话和候选内容，注意保密。不要将整个状态目录作为诊断附件。

## 模型与对话

配套 WB 1.11 的宿主在同一本机用户档案中共享供应商连接、模型列表和默认目标。命令行 `omnicode model` 切换的目的地也会影响其他跟随默认的项目。预算参数、用量、审批和明确指定模型的会话保持独立。系统凭证留在系统安全存储，临时凭证只在本次项目进程内有效。不同用户或不同 `OMNICODE_HOME` 各有独立设置。

先在**自己的回环服务**上确认模型标识，提供流式 Chat Completions 和用量。以下端口、模型标识和费率仅作演示，须按实际服务调整。不要将本机代理指向未核准的外发服务。

```sh
omnicode model local http://127.0.0.1:8080/v1 local
omnicode model show
omnicode ask "请解释这个合成示例" --key example-one --json
omnicode plan "为一个加法函数设计测试" --background
omnicode task list
omnicode session list
omnicode budget
```

首次配置时，`--tokens` 和 `--cost` 各自默认 0，表示项目累计 Token 和费用不限。`--rate` 是每百万 Token 的估算费率，默认为 1,000,000 微美元，必须是正整数。费用上限也使用微美元。切换模型时省略的参数保留原值。例如 `omnicode model go --cost 2000000` 设定 2 美元费用上限，`omnicode model go --cost 0` 只解除费用上限。用 `model show` 核对配置，`budget` 查看用量。切换模型和取消上限都不会清零历史用量。实际费用以供应商账单为准。

保存结果不确定时，先查当前模型。若指定了 `--key` 和 `--revision`，使用原键、原修订及相同参数读取原回执。旧版服务无法识别省略预算或零值的请求时，先升级并重启本机服务。

外部联测由可信宿主在启动时提供 OPENCODE_GO_API_KEY。不要把凭证填进命令、配置或会话。使用 `omnicode model go --tokens 32768 --cost 32768 --rate 1000000` 选择预绑定模型。执行前查看 `omnicode approval list` 核对确切的提示、历史、目标、模型、时限及修订。用 `omnicode approval approve <id> --revision <N>` 或 `reject` 决定。提示数据只应来自获准外发的内容，敏感串筛查不能替代人工确认。工程执行审批还要核对允许的文件、可写范围和测试配置。

交互入口用 `omnicode`，继续会话用 `omnicode resume <session>`。输入 `/help` 查看按功能分组的命令。Tab 补全命令，`/follow <run>` 重新连接当前会话的工作，`/exit` 只关闭当前视图。命令行的 `--stdin` 接受短文本，`--json` 输出单个值，`--jsonl` 依次输出事件和最终状态。固定请求键可查询同一输入的原结果。状态命令使用操作前的 revision。对等待中的请求用 `task pause` 和 `task resume`，运行中的任务用 `task cancel`。断开并不表示远端调用被取消。

| 退出码 | 解释 |
| --- | --- |
| 0 | 命令已完成或后台请求已登记 |
| 1 / 2 / 3 | 执行错误、输入错误、配置或能力缺失 |
| 4 / 5 / 6 | 未授权、等待审批、需要核查 |
| 7 / 8 / 9 | 预算不足、版本不支持、修订冲突 |
| 130 | 用户中断或任务取消 |

## SDK 与回环 API

```ts
import { connect } from '@omnioperator/product-sdk'

const client = await connect()
try {
  const project = await client.projects.open({path: process.cwd()})
  if (!project.info.trusted) throw new Error('请先在本机核验项目并授信')
  const session = await project.conversations.create({title: '示例', requestKey: 'example-session'})
  const run = await session.submit({mode: 'plan', text: '核对合成数据', requestKey: 'example-run'})
  for await (const event of run.events()) console.log(event.sequence, event.kind)
  console.log((await run.result()).state)
} finally {
  client.close()
}
```

`omnicode api start --ttl 300` 为当前已信任项目签发短期状态读取权限。一次性输出含明文令牌，禁止录屏、转贴或写日志。只绑定 127.0.0.1，最多一小时。通过 HTTP Authorization Bearer 认证，按随包 openapi.json 访问 POST /v1/rpc 及 GET /v1/events。接口仅提供状态，不能提交任务或读取审批正文。SSE 断开后以 Last-Event-ID 恢复。`api stop`、撤销项目信任或关闭 Daemon 均会关闭监听。

## 受控工程

当前可使用专用 Linux Docker 引擎、经验证的固定工具链镜像和独立的回环模型。以非 root 账号运行。模型和用户项目不能指定执行程序或引擎。可信宿主按 tests/product/platform.test.ts 的示例，以 0600 权限写入用户状态的 projects/项目编号/environment.json。必需的 project、image、executableDigest、files、writable、expires 和 suite 绑定项目、镜像、程序摘要、相对路径、写入子集、毫秒期限和无 Shell 的 CP12 测试。合成工程覆盖 Node、TypeScript 6.0.3、Python、Go、Rust、C 和 C++。本机编译器、链接器和运行样例均在隔离镜像内执行。测试程序由宿主绑定，禁止现场下载依赖。

`project scan` 先索引。当前清单最多 128 个文件，每项小于 3,600 字节，编码后总量小于 20,000 字节。未登记时 `run` 明确拒绝。为项目配置预算后用 `omnicode run "修复加法函数" --background` 登记，核对并批准后查看 `task list`、`diff`、`tests` 和 `project inspect`。最近四个通过验证的候选可按运行编号查阅。差异仅供检查，未经独立交付审批不会写入原文件、提交或推送。当前未开放任意终端或服务端口。macOS 需要独占 VZ 环境及密钥配对。Windows x64 使用单独登记的 WSL2 发行环境。禁止复用个人环境和 Docker Desktop 引擎。缺少登记或信任时拒绝运行。

### 工作区镜像与受信桥

默认只投影获准的小文件集合。需要物化工程时，由受信操作者核对扫描结果，选择性地将本次 `project scan` 返回的完整摘要填入环境清单的 `inventoryDigest`。这会在批准后复制全部已索引的文件，包括非工具目标。将含有机密的材料移出索引范围，检查清单及目标客户机后再批准。项目内容不可决定该配置。

每份镜像独立于工作树和工具可写目录。文件限额为 50,000 项、合计 512 MiB，按 1 MiB 块校验并同步。跨信任修订不复用缓存。身份或摘要变化时重新扫描，重新核对批准范围。通过 `project inspect` 查看最近作业的 `snapshots` 和 `bridges` 统计。大副本暂不扩大 read、edit、test 的工作负载限制。缓存和独立副本保留在受限目录，项目长期使用前应检查空间。

使用下文自动引导可新建专用环境。手动配对时要求现有独占环境，关闭主机目录共享、SSH 代理及自动端口转发。将核验后的 Linux 包解压到客户机用户的 `~/omnicode-v2`。在客户机用户的私有 `~/.omnicode-v2` 和宿主项目私有状态目录中各部署一份专用的 32 字节随机 `bridge.key`。Unix 私有目录使用 0700，配置和密钥使用 0600。密钥不放入原始项目、模型或远端。

宿主的 `bridge.json` 由可信操作者登记以下内容，审批后任何改动均须重新绑定。

| 字段 | 可信来源 |
| --- | --- |
| instance | macOS 专用实例名，或专用 WSL2 发行环境名 |
| program、launcher | limactl 或系统 wsl.exe 的真实绝对路径及文件 SHA-256 |
| home、profile | macOS 的专用 LIMA_HOME 与该实例 lima.yaml 原始字节的 SHA-256 |
| machine、boot | 客户机 /etc/machine-id 的文件 SHA-256 和 /proc/sys/kernel/random/boot_id 的值 |
| packageDigest | 客户机分发包 manifest.json 的文件 SHA-256 |

客户机中使用独立非 root 账号和该隔离环境的 Docker 组，控制通道只启动随包入口。环境管理员属于信任边界。核查旧作业前不得删除旧环境或替换配对材料。项目宿主丢失首次返回时只在原绑定有效期间重连读取回执。仍不确定时保留待核查状态。

[ADR-210](../decisions/README.md#adr-210-桥接构建在首个模型请求前续期) 之后，Bridge V2 两端都支持时，普通构建在客户机完成内容接收后即开始续期，覆盖首次请求模型之前的隔离准备。每 800 毫秒复查有效性，连续五秒未续期即停止接受迟到回复。新旧混用仍要等首次模型请求。独立复验沿用自己的就绪帧。任何就绪或续期记录都不证明执行已停止。

R34 及更早的桥接环境在准备较慢时可能失联。若出现核查提示，保留原运行编号、配对和两端私有档案，按原作业查执行回执、操作与停止证明。不要再次批准、重装、重配或删除该实例。另验新包须新建无未决作业的独占环境。仅在查清原执行后，才可按配套版本和冷备停服回退。配对档案、私钥和工作树不可附到公开记录。

## 本机交付与核查

CLI、TUI 的 `/delivery` 和 SDK 的 `product-sdk/operator-v1` 使用同一个本机通道。HTTP 和模型均没有这些操作。先查 `diff` 与 `tests`。每次独立核对，从上一步结果取得尖括号中的值。写回、还原和提交申请只有 120 秒有效期。

```sh
omnicode delivery apply <run>
omnicode delivery approve <ticket> <digest>
omnicode delivery inspect <ticket>
omnicode delivery undo <run>
omnicode delivery commit <run>
```

`undo` 和 `commit` 二选一，各自需要新的 approve。用 reject 拒绝尚未执行的申请。工作区、暂存、信任或候选变化会阻止过期请求。写回仅替换清单中已有的单链接文件，保留换行和 BOM。原始字节留在私有数据库，撤销、提交或显式清除会话会删除对应撤销记录。多个文件分别重命名，无法保证跨文件原子写入。出现 review 时先 inspect，核对原请求和现场。只有实际清单与意图完全一致才可用 `delivery resolve <ticket> <digest>` 结算。此操作不会再写文件或执行 Git 提交。部分写入和未确认的索引继续阻塞，切勿替换档案或重新派发。

正式提交须在私有项目目录放置只允许本人读写的 git.json，字段为 project、program、sha256、name、email。填写项目编号、已安装 Git 的规范绝对路径、二进制 SHA-256 和本仓库已配置的作者、提交者共同身份。程序不会更改 Git 署名。预览支持普通 SHA-1 工作树、独立本地分支引用、无暂存变更和受限配置，不接受含活动钩子、受保护快照或需要自定义过滤器的仓库。

双端发布另需私有 publish.json，字段为 project、branch、github、gitee。后两项仅接受对应站点的 HTTPS 仓库地址，禁止内嵌凭证。依赖系统已配置的凭证助手。先用 `delivery publish <run>` 预览，确认两个目标、父提交、候选和五分钟期限后用 `delivery send <ticket> <digest>` 单独批准，发送前可用 withdraw 撤销。丢失确认只用 reconcile 核验，只有能证明一端已达目标且另一端未提交，才可在原范围内手动 repair。所有决定均需原编号和摘要。双端发布不能保证原子性。

`search <文本> [游标]` 只返回相对路径、行号和内容摘要。草稿用 `draft <会话>` 读取，加 `--stdin --revision <版本>` 写入。受信工程配置可以启用 independentReview，审查者使用独立会话且没有开发工具。language 可选择 clangd，extensions 绑定已核准的 PD22 Skill 或 stdio MCP。terminal 只接收清单内的 entry 脚本及可选的 port 和 body 摘要。PTY 和本地预览仅在禁网隔离环境中运行。`terminal <run> [代次]` 连接或接管观察权，无任意输入和宿主端口转发。

## 故障处置

使用 `project checkpoint` 建立当前投影摘要，`logs <cursor>` 重读事件。`export` 输出当前会话和用量，需当作敏感数据保管。清除会话不连带清除已经分出的独立会话。项目目录替换、未决副作用或检查点异常时停止新增工程派发。保留原状态、操作编号和证据，不改库、不按新键重试，不把未知状态计作失败。检查关联的内核回执、环境停止证明及原目标后再决定处置。不可通过克隆旧状态重新取得预算或授权。

### 会话加密备份与隔离恢复

包内 archive.mjs 通过已启动的 Daemon 导出当前已信任项目的会话和已结算用量。拒绝在途、待审批、待核查或费用未知的项目。备份文件和新用户目录必须使用绝对路径并位于项目之外，父目录必须私有，目标不得已存在。两次操作均需从标准输入管道传入同一份随机口令，至少 16 字节。不要把口令放在参数、仓库或终端历史中。

```sh
./bin/node archive.mjs backup "$PROJECT" "$PRIVATE/history.bin" < "$PROTECTED_PASSPHRASE_FILE"
./bin/node archive.mjs restore "$PROJECT" "$PRIVATE/history.bin" "$PRIVATE/new-profile" < "$PROTECTED_PASSPHRASE_FILE"
OMNICODE_HOME="$PRIVATE/new-profile" ./bin/omnicode --project "$PROJECT" session list
```

仅恢复到原物理项目对应的新档案。当前恢复策略保留对话顺序及已结算用量，使用新项目号和会话号，所有会话默认归档，项目重新核验信任。原始凭证、任务、审批、候选文件、运行环境和模型设置均不复制。档案使用 scrypt 派生密钥和 AES-256-GCM 认证加密，无法找回遗失的口令。恢复不能用于恢复未完成的外部执行。大于单次 IPC 上限的会话导出需后续分块支持。

## 仅供开发联验

普通用户可以直接使用包内自检。以下命令需要源码及锁定的工具链。不要在 CI 中设置联验凭据。

- `pnpm run product:platform-lab` 只用于已配置的独占 Linux 引擎。用 `OMNI_CONTAINER_FIXTURE` 指定私有 JSON 文件，其 `image` 和 `executableDigest` 分别绑定预装的离线工具链镜像和执行程序摘要。先核对容器清单为空，结束后重新核对。
- macOS 或 Windows 通过受管客户机执行时另设 `OMNI_PRODUCT_BRIDGE=1`，并在上述 JSON 的 `directory` 字段指定含 `bridge.json` 和 `bridge.key` 的私有目录。测试在独立临时项目中复制配对材料。启动加法例子后，设 `OMNI_ENGINEERING_MATRIX=1` 可复验七种语言、扩展和预览服务。构建镜像时将 OMNI_FIXTURE_TYPESCRIPT 指向当前锁定的 TypeScript 包目录，按需准备 Ubuntu 24.04 的系统工具链、Go 1.22 和 clangd-18。macOS 的断线专项另设 `OMNI_PRODUCT_DISCONNECT=1`。仅在对应环境通过探测后计入实测。
- `pnpm run product:model-live` 通过合成项目显式验证模型外发。只从受信进程注入 `OPENCODE_GO_API_KEY`。将 `OMNI_PRODUCT_ACCOUNT` 指向同一个长期保留的规范绝对目录，Unix 仅本人可访问，权限 0700。该目录独立于临时项目与源码，保留 `product-phase6.sqlite`。账本包含首次规划并在每次请求前预留额度。退出中断的预留先核查，禁止删除、切换账本或并行使用多份副本重置额度。

- 自包含候选联验使用 `pnpm run product:candidate <解压目录>`，需指定受信的 OMNI_CONTAINER_FIXTURE。通过 OMNI_GIT_PROFILE 提供不含项目编号的私有 Git 档案后才验证临时库的提交与发布撤回。默认使用双 Worker、两个写入文件和本机 SSE。故障注入只针对驱动创建的临时项目，离线运行不访问远端。只有显式追加 `--live` 时才向 Go 供应商提交合成输入，需使用同一份阶段账本。只在原始记录核实后处理未知用量。
- 安装自检未通过时保留原始报告。installationStep 区分首次安装、重复升级和版本启动。failureClass 仅列受限错误类别，不输出用户名、路径、子进程正文或凭证。

## 服务、凭证和登录项

在解压目录使用随包 Node。先关闭对应档案的 Daemon。工具和服务必须使用同一个 OMNICODE_HOME。命令仅在本机受信环境执行。

```text
./bin/node system.mjs credential status
./bin/node system.mjs credential set
./bin/node system.mjs credential remove
./bin/node system.mjs login plan <安装目录绝对路径>
./bin/node system.mjs login enable <安装目录绝对路径>
./bin/node system.mjs login status <安装目录绝对路径>
./bin/node system.mjs login disable <安装目录绝对路径>
```

Windows 使用 bin 下的 node.exe。set 只接受来自受信凭证提供方的单行标准输入管道，不接受终端直输和命令行参数。再次 set 完成轮换，读取复核成功后重新启动服务。不要使用带明文密钥的 shell 历史。macOS 使用系统钥匙串，Linux 需要带会话总线、已解锁集合及 /usr/bin/secret-tool 的 Secret Service，Windows 使用 CurrentUser DPAPI。Unix 标记文件只含档案引用，Windows 文件仅保存密文。已有环境变量 OPENCODE_GO_API_KEY 优先，仅做进程内临时注入。系统库锁定时本地功能仍可用，排查时先执行 status。卸载前用原档案移除绑定。

登录项默认关闭。plan 校验本版安装清单、启动脚本和 Node，输出目标文件及摘要。enable 写入当前账号的 LaunchAgent、XDG autostart 或 Windows 启动目录，下次交互登录生效。只接受文件内容匹配的重复操作，不覆盖其他登记。迁移、重装或卸载前先 disable。此操作不终止已运行的进程。旧版若没有启动脚本摘要，需要先完成升级。

## 介入和核查

本地 CLI 使用 `omnicode interventions [运行编号] --json`，TUI 使用 `/interventions [运行编号]`。省略编号时显示待办和最近 16 条已结束记录。只展示当前信任修订的数据。明细包括审批状态、运行代次、Worker、介入类型和进度、交接及验收数量、交付单、终端、HTTPS 查询、桥接及用量状态。旧客户机未回传的事实保持缺失。视图对 HTTP 读者不可用。通过原有审批、控制或交付入口提交决定，不允许用视图覆盖授权。出现 inspect-only 时保留原键核查，不发起重复写入或模型请求。

备份仅在任务、交付、用量与查询均已核销时进行。密文和临时文件放在同一私有目录，需支持硬链接。失败时先确认目标文件是否已完整发布，禁止以空文件覆盖。恢复只针对不存在的新档案，恢复目标已存在时核对原始结果。磁盘已满时先恢复容量，保留原库和日志，再打开项目核查，不清空状态库。

## 固定目标 HTTPS MCP

仅用于获准的本地模型与只读服务。受信环境档案的 extensions 增加一个 kind 为 https 的 PD22 记录，与 stdio 二选一。服务 id 对应不可写的 services/<id>.mjs 选择器，按相同工具名返回经核对的唯一参数。选择器在隔离环境中执行。私有配置另含 https 对象，按顺序写入 endpoint、ca、descriptor 和 value 四项。endpoint 是无用户信息和查询参数的 HTTPS IPv4 地址，路径固定 /mcp。ca 是与 IP 匹配的单张公开 PEM 证书，descriptor 为 EX07 signature 计算的工具描述摘要，value 为批准的 1–96 位短标识。PD22 digest 用 cp-core 的 hash 计算 [选择器文件条目数组, https 对象]，重新签发配置与审批后才可轮换。

每轮最多一次 HTTPS 调用。工具声明、入参和原始 K16 成功回执需全部匹配。未决意图保留并拒绝重发。实测参考 tests/product/https-fixture.ts。构建后用 `node scripts/product-mcp.test.mjs` 在本地临时证书上测试，需 openssl。专用客户机按平台验收流程另设 OMNI_MCP_HTTPS=1 和 OMNI_ENGINEERING_MATRIX=1。

## 实网联测与交付

- `node scripts/product-candidate.mjs <解压目录> --live --multi-file --ledger-case` 运行合成跨包任务。显式指定长期账本、受信 Git 档案、专用隔离环境以及只在该进程有效的模型凭证。DeepSeek V4.1 Flash 的显式联测按所有者授权解除阶段总额封顶，仍按请求计量并保留不确定的整笔预留。未设置 --live 的默认联验不访问模型供应商。加固包的故障专项可单独传入 --interrupt-delivery --inspect-governance。
- GitHub 需要专用凭证助手时，私有 Git 档案可显式指定 githubCli 的规范绝对路径及 githubCliDigest 的 SHA-256，另可指定 githubProxy 的 HTTP 回环地址。配置变化使旧票据失效。公网试验必须另行显式传入 --publish-lab，受限当前两个指定仓库、专用临时引用及独立授权。该选项与 --live 互斥。任何端点不明时先查原引用，禁止重发。

## 不接入真实登录会话的启动复验

在对应原生平台执行 `node scripts/product-system.test.mjs <解压目录> --exercise-command`。该专项创建临时安装和测试账号目录，读取生成的 plist、XDG 或启动目录脚本，核对命令再单独启动，查询服务、验证活跃锁、停机并重新获取锁。不会把登录项加载到当前桌面会话。SQLite 的锁文件可以在停机后继续存在，以能否取得独占事务判定释放。

在独立 Linux 验收机准备一个空的、非 root 测试用户独占、权限 0700、容量恰好 2 MiB 的临时 tmpfs 挂载点后，可执行 `node scripts/product-space.test.mjs <解压目录> <挂载点>`。脚本不自行挂载磁盘，不在主机工作区注入故障。三个独立进程验证满卷事务回滚、已提交内容保留和后续写入。

## 专用环境安装和重启

在已核实发布来源与 SHA-256 的宿主包根目录执行。macOS ARM64 使用 VZ，Windows x64 需已启用 WSL2 和 systemd 支持。分别提供同次构建的 Linux ARM64 或 x64 压缩包。安装路径须为私有父目录下尚不存在的绝对路径，不要放在项目或共享卷内，Windows 先检查父目录继承的 ACL。

```sh
./bin/node environment/product-environment.mjs install "$PRIVATE/guest" "$LINUX_KIT" "$TRUSTED_SHA256"
```

```powershell
.\bin\node.exe .\environment\product-environment.mjs install "$Private\guest" $LinuxKit $TrustedSha256
```

脚本只创建新客户机，记录 instance.json，部署已校验的发行包与 TypeScript 6.0.3，准备 Docker 和隔离工具链并生成 fixture.json。依赖 Ubuntu 24.04 仓库网络。可用 OMNI_LIMA_ARCHIVE 或 OMNI_WSL_ARCHIVE 指向本地引导包，仍要核对内置摘要。上游 current 文件更新、摘要不符、虚拟化不可用、下载或校验失败时停止安装，勿跳过校验。保留失败实例供查证。销毁时先核实 instance.json、未决执行和私有目录，只清理对应的专用实例，禁止重置整个 WSL 或容器环境。

Linux 入口使用专用容器引擎。在已准备的独占 Linux 环境内按开发联验章节构建镜像。引导脚本没有启用宿主虚拟化、修改系统登录项或授予项目执行权的功能。

配套 WB 1.11 的直连工作台在「设置 → 构建环境」点「选择环境目录」。选择含 fixture.json 的私有安装目录，桥接平台还需 bridge.json 与 bridge.key。系统窗口核对后在用户档案登记该目录。禁止包含项目或作为项目子目录。各项目单独扫描、确认文件范围、检查入口和期限。保存后可继续使用至范围或绑定变化、到期。客户机重新配对后需选择新目录，再核对项目范围。

使用原版或手工维护高级声明时，首次登记按工作区镜像与受信桥章节，将生成的 bridge.key 和 bridge.json 放入匹配的私有项目目录。fixture.json 内的 image 和 executableDigest 用于核对 environment.json，写入范围、测试程序和期限由操作者审批。不要将 fixture.json 直接用作项目授权。

客户机重启会使旧绑定失效。VZ 先用原实例对应的 LIMA_HOME 和 limactl 启动。WSL2 按原登记名唤起。执行以下命令重新核对引导器、机器、密钥、发行清单、Node、启动代次和镜像。Windows 使用 bin 下的 node.exe。第二个路径须不存在。

```sh
./bin/node environment/product-pair.mjs "$PRIVATE/guest" "$PRIVATE/new-binding"
```

只为新任务登记新的配对结果并重新审批。原绑定、原账本与未知操作的凭据保留供只读核查，禁止覆盖或重放。

## 本机协作工作台

在受信项目中运行 `omnicode arcs help`。可用 CLI 传一个 JSON 对象，也可使用 --stdin 传入。对写入命令保留 --key 和原始请求，失去确认后先查对应历史，核对同一项目和信任修订。示例中的时间按 Unix 毫秒表示，实际操作需选定合适的到期时间。

```sh
omnicode arcs subject '{"id":"foundation","kind":"workstream"}' --key demo-a --json
omnicode arcs subject '{"id":"extension","kind":"workstream"}' --key demo-b --json
omnicode arcs propose '{"source":"foundation","target":"extension","types":["review"],"until":1893456000000}' --key demo-link --json
omnicode arcs list --json
```

TUI 输入 `/arcs` 选择操作，按提示逐项编辑。列表以逗号分隔，空列表填 []，复合字段输入对应 AR05、AR11 或 AR12 对象。写入前预览并输入 confirm，/back 放弃当前编辑，/quit 返回。使用 relationship 查询真实 id 和 revision 再 activate。契约先 validate 与 impact，再 change，按候选指纹提交意见、批准与发布。组成员变更前用 membership 核对原修订。服务端复核权限、版本、依赖与证据。这个本地编辑器只允许当前所有者代表自己的主体。

对启用了独立审查的双 Worker 工程，用 `intervene` 选择同一会话的 assist、takeover、integration、review、arbitration、recovery、human、domain。例子为 `omnicode arcs intervene '{"session":"会话编号","kinds":["assist","review"]}' --key intervention-1 --json`，替换为实际编号。用 pending 核对，空数组撤回。需要绑定关系时同时提供 subject、relation 和 revision。下次工程申请还需审批，介入内容参与审批摘要。接管只针对没有执行权限且尚未派发模型请求的审查员。核对 `project inspect` 中的介入、交接和验收结果，未核销时停止后续写入。

## 历史归档迁移

离线执行。先保留原密文和原活动档案，按备份要求准备口令输入。下列路径均为绝对路径，两个新目标均须不存在。

```sh
./bin/node archive.mjs migrate "$PROJECT" "$PRIVATE/old.bin" "$PRIVATE/v2.bin" < "$PASS_FILE"
./bin/node archive.mjs restore "$PROJECT" "$PRIVATE/v2.bin" "$PRIVATE/restored" < "$PASS_FILE"
```

新备份使用 V2。恢复支持原版 V1 和 V2。迁移只接受 V1，校验认证密文、物理项目身份、会话和已结清用量，重新加密后发布。新档案不继承信任、授权、审批、待发任务及执行历史。项目不符、密文损坏或用量未决时保留原件，禁止通过迁移清除未决操作。旧客户端回退读取原 V1。
