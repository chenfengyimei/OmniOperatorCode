# Agent 工具和隔离终端

工具按本轮角色、工程授权和执行端实际登记。可用能力以当前模型请求里的工具描述为准。未配对、只读通知和固定复验不会自动获得工程终端。

| 角色 | 可用能力 | 验证与限制 |
| --- | --- | --- |
| Super 的 Main | 分工、复用、补充指令、失败介入、汇总。查询主会话、Worker、个人调用、检查与待处理状态。在获准的会话管理外部订阅 | 不执行项目命令，不持有宿主目录和密钥。外部事件正文是数据 |
| 开发 Worker、直接 Work | 读取候选文件，精确编辑，按允许的目录创建文件，执行固定测试、隔离命令，委托调查 | 工具按任务提供。模块 Worker 可按模式检索文件、与 Main 协调接口。命令仅能看见候选中的文件 |
| 临时子代理 | 探索、搜索、调用一次获准的命令或测试并解释回执 | 不写入工程、不再派生。命令共享父任务的候选和授权 |
| 专项工程工具 | 显式登记的 Skill、MCP 查询、clangd 符号和定义、受管终端或服务探测 | 各自使用固定配置，能否组合取决于工程声明。固定探测与交互式终端不同 |

主会话回答能力问题时会先核对执行端、模型与工程声明。显示的可选工具仍取决于当次任务，工具是否成功要看对应回执。开发 Worker 的 `edit` 和 `create` 改变候选，`read` 仅读取。单个 Worker 在首次编辑前可以根据已读源码或基线测试再委托调查。调查子代理可在已分配的源码内连续搜索不同的字面量，长行只返回命中附近的摘录。命令或测试按委派类型提供一次执行机会，不能直接调用模块检索、Skill、MCP、语言服务或再次委派。

### 连续查询与用量

用 `list_super_sessions` 查找会话，再用 `get_super_records` 核对请求状态和分工。要追查某次失败，用 `get_worker_records` 查找任务，再用 `get_worker_activity`、`get_worker_checks` 和 `list_worker_attention` 分别查看个人调用、检查结果与待处理问题。共享检查归属于本次任务。

单独查询时，每页条数会根据窗口和项目剩余额度变化。保持查询条件不变，把 `next` 原样传给下一次的 `offset`，直到 `next` 为 `null`。不要按固定条数跳页。`available=false` 表示审批时没有可用记录。`omitted` 表示有内容未能返回，这时无法确认全部结果。估算页长不会发送请求或新增预留。

Main 可用 `list_external_sources` 查询当前订阅，用 `list_external_events` 查实际收件。按接收人和进度联合筛选时，两项必须属于同一个处理请求。接收时无人订阅的记录也能查到。详见[外部事件查询](WEBHOOKS.md#工作台管理的信息源)。

Main 和获准查询的 Worker 翻页时，可以把已读的完整批次移出本轮上下文。回执中的 `earlierBatchesOmitted` 表示早先的内容已省略。继续查询时保留原问题、最新一批完整回执以及来源管理和派工回执。最新一页本身过大时可能只返回部分记录并结束查询，不能据此声称已读完。项目 Token 和费用默认均为 `0`，表示不限。每个模型请求仍按实际用量记账，详见[预算中心](WEB.md#预算中心)。

窗口不足以装下完整工具说明时，宿主会缩短说明。外部事件请求优先保留已授权的事件工具，普通 Super 讨论保留会话与 Worker 查询。Worker 仍然只能查询自己的订阅和实际收件。若问题、必要回执和精简后的工具仍超出单次窗口，模型只能依据已有内容回答。

需要统计或查找信息源时，单独调用 `list_external_sources` 并传 `summary=true`。用返回的 ID 按需查询配置和订阅明细。每次按 `next` 续查列表，按 `more` 续读单条信息源。见[信息源详情分页](WEBHOOKS.md#信息源详情分页)。

外部事件信息量大时，单独调用 `list_external_events` 可按模型窗口分页。继续读取列表用 `next`，继续正文用 `nextContent`，接收人、任务历史或来源详情使用 `more` 返回的参数。详见[事件详情分页](WEBHOOKS.md#事件详情分页)。

### 跟进仓库事件

Main 在外部事件管理轮次通过 `manage_external_source` 的 `task` 操作向已收件的会话提交 `review`、`test` 或 `merge-plan`。先查询原事件与实际接收者，记录返回的运行编号。受理后在新一轮读取最新状态。审查只读本地 Git 差异，测试按项目声明调用现有隔离检查。生成合并建议不会改动本地或远程仓库。见[处理参数和回执](WEBHOOKS.md#跟进已投递的-pr)。

## 选择与执行

| 使用端 | 工程命令解释器 | 文件与工具链 |
| --- | --- | --- |
| macOS ARM64 | 专用 VZ 内的 Linux Bash | 使用客机镜像内工具。无法直接调用 Xcode、宿主 zsh 配置或钥匙串 |
| Linux | 专用隔离镜像的 Bash | 使用镜像内工具，不接管用户的容器引擎 |
| Windows x64 默认 | 系统 Windows PowerShell，AppContainer 和 Job Object | 随包 Node 和 TypeScript，系统命令受隔离策略约束，无需 WSL |
| Windows x64 可选 | 已登记的专用 WSL2 Linux 环境中的 Bash | 要求专用安装和有效配对，普通 WSL 发行版无法提供所需的执行及停止凭据 |

在 Windows 上可以直接使用 `Write-Output 42`。批处理或包脚本需要嵌套 PowerShell 时，先用 `Get-Command omni-ps.cmd` 检查入口，再用 `omni-ps "Write-Output 42"`。批处理也可以写 `powershell.exe -NoProfile -NonInteractive -Command "%OMNI_PS_INIT% Write-Output 42"`。直接启动新解释器时，系统可能无法自动发现外层已经加载的命令。执行端只把随包 Node、系统命令和系统 PowerShell 等受管目录加入私有 PATH。需要定位 Node 时可用 `$env:OMNI_NODE`，在批处理里用 `"%OMNI_NODE%"`。嵌套调用仍属于同一次任务，沿用相同的权限、截止时间和退出码检查。

登记成功只表示声明与执行平台相符。macOS 的 VZ 与 Windows 的 WSL2 在启动任务时还要核验配对凭证。若选择的解释器不可用，先查看设置中的构建环境和会话中的命令回执。

工具内部名为 `bash`。模型根据本轮声明使用相应语法。例如要在服务器子目录核对接口脚本，可以发起以下工具调用。

```json
{
  "command": "node -",
  "cwd": "backend",
  "timeoutMs": 30000,
  "stdin": "const fs = require('node:fs'); console.log(fs.existsSync('server.js'));"
}
```

- `command` 必填，最多 12000 个 Unicode 码点。默认目录 `.`，`cwd` 使用正斜杠，必须是候选里已有文件的上级目录。不能填写宿主路径。
- `stdin` 是可选的 UTF-8 文本，最多 12000 个码点。整次参数 JSON 含转义至多 16384 个码点，工程执行报文含元数据至多 60000 字节。两项不能同时用到各自上限。不要发送凭证。
- 每次命令都从独立副本启动。请在消息中写清目录，例如「在 backend 子目录运行 python --version」。带空格的目录请用引号包住，比如「在 "src\前端 App" 子目录执行 node 读取 value.js」。工作台会提示 Worker 使用已批准的相对目录 `src/前端 App`。以展开命令后看到的 `cwd` 或实际命令为准。手动范围不会因此扩大。
- 超过 4096 码点的命令由配套执行端验齐全部分片后一次运行。旧执行端可能拒绝，请更新配对。Worker 步骤预览最多 3072 个 UTF-16 单元，末尾的 `[truncated]` 表示显示受限。确认执行结果请看退出码。
- `timeoutMs` 为 1 至 3300000 的整数，默认 55 分钟。取消、授权到期或续租失败可以提前停止。测试套件有独立的时限。
- 代码在离线临时副本运行。命令结束后文件变更丢弃，持久修改通过编辑、创建、验证和交付流程。结果含退出码、筛查后的摘录和截断标记。受管终端和获准的扩展单测失败时会返回诊断。新版执行端根据上下文保留最多 16 KiB，旧请求仍为 3200 字节。传给模型时还会计入嵌套 JSON 的转义开销。窗口较小时保留退出码和完整尾行，只有超长单行时取开头，标明截断。步骤详情省略标准输入和原始输出。
- 退出码 0、非零、无法判定分别对应通过、失败和未确认。超时、取消或缺失回执不能算作通过，不能据此自动重复提交。命令成功也不能代替交付前的单元测试。只读任务中有任意一条命令失败时，主会话与 Worker 保留失败项序号和退出码。后续探测成功不会覆盖先前失败。
- 普通开发流程要求可核对的候选修改和测试。现在支持受管的只读命令/测试任务。它们沿用项目授信、隔离、停止证明和退出码回执，不提供编辑或交付权限。持续交互式终端、任意宿主工具和联网安装依赖仍未由该接口提供。

Linux 受管 Bash 构建最多使用 256 个进程和线程，单进程可打开 4096 个文件描述符。同一任务仍共享 2 GiB 内存。Gradle 默认使用两个构建 Worker，缓存随本次执行清理。运行 JVM 或原生程序时，可执行输出应放进本次的 `$OMNI_BUILD_DIR`。

## 只想运行命令或测试

| 在 Super 或 Work 发送 | 实际范围 |
| --- | --- |
| `运行 node --version` 或 `/run node --version` | 交给当前隔离解释器，自动模式下单独的版本探测无需提供项目源码 |
| `/run node --test` | 在授权副本里用 Node 24 自带的测试工具发现并执行测试。显示测试工具报告的总数、通过、失败、取消、跳过和待办。零项会单独标出。输出不完整时不推断测试数量 |
| `/run Get-Command node,tsc,cmd.exe` | Windows 原生环境的 PowerShell 命令。切换解释器请用设置中的工程环境选择器 |
| `/run node --run check` | 运行最近的 package.json 中的 check 脚本。内置 PowerShell 支持单独的 `node --run 名称` 和 `node --run=名称`，在项目副本内解析后用系统 cmd.exe 执行单行脚本。可在 `--` 后传入字面参数，例如 `/run node --run build -- --mode=dev "前端 App"`。复杂表达式交由当前解释器处理。Linux 使用 Node 24 自带入口。不会自动运行 pre/post 钩子或安装依赖 |
| `在 src 子目录运行 node 检查 index.js 的数值` | 只读命令。会在批准清单内寻找 src 的输入。带有明确修改目标时进入开发流程 |
| `/run bash scripts/check.sh` | Bash 读取获准的脚本和项目输入。脚本需要的依赖必须已在客机或本轮清单内 |
| `运行 bash scripts/update.sh` 或 `运行 npm run lint:fix` | 按命令处理。脚本名、选项或任务名里的修改词不授权编辑。命令生成的临时文件不会写入项目 |
| `/test` 或「运行单元测试」 | 运行当前配置的固定检查，自动模式可附带已识别的配套测试。检查范围见预览，空项目不会生成虚假的通过结果 |
| 「修复接口并运行测试」 | 进入开发流程。可以先复现已有问题，完成后仍需检查实际变更 |

`/shell`、`/bash`、`/powershell` 与 `/run` 都表示请求使用当前解释器。消息不会切换系统级执行端，也不会把原文直接交给宿主执行。普通命令由模型提出结构化调用，工程宿主校验后交给隔离端。命令没有编辑、创建、写回或交付权限。审批页可以查看读取清单，手动范围不会自动扩展。

### 修改 Shell 脚本

在 Super 或 Work 里发送「修改 backend/count.sh，把结果改成 76，然后执行 bash backend/count.sh 检查输出」。Windows 内置环境可用「新建 scripts/orders.ps1，输出今日订单数量」。也可以在 **设置 → 构建环境 → 验证入口** 选择对应的「检查语法」。

Linux、VZ、WSL2 端支持编辑 `.sh` 和 `.bash`。固定检查使用 Bash 的 `-n`，声明 sh 或 dash 的脚本用 dash。Windows 内置环境支持 `.ps1`、`.psm1`，使用 PowerShell 语法分析器。固定检查不执行脚本。行为以单独的命令或配套测试回执为准。其他平台的脚本可作为只读输入。已有 `test.sh`、`*.spec.ps1` 等测试入口保持只读。

在配有 Zsh 的 Linux、VZ、WSL2 中，可以编辑 `.zsh` 文件。检查使用 `zsh -f -n`。先发 `/tools` 确认配对镜像是否包含 Zsh。旧版镜像可能缺少它，更新工作台不会补装镜像工具。切换执行端后，自动范围会保留兼容的验证入口。如果入口仅适用于上一环境，则从项目中重新选择。手动范围需要核对后保存。

### 修改 JSX 与 TSX

可以在 Super 或 Work 里发送「修改 src/Count.tsx，把数量改为 76，并运行已有测试」，也可以在空目录要求新建 JSX 或 TSX 组件。手动范围在 **设置 → 构建环境 → 验证入口** 选择「检查语法」。已有的 `.test.tsx`、`.spec.jsx` 等测试文件只能读取，不能选作内置 Node 测试入口。

组件检查使用随包 TypeScript 编译器解析语法，不加载 React 或运行组件。普通 TypeScript 入口仍做类型检查，同一候选中的 TSX 导入会参与解析。需要验证整个项目的类型、依赖或渲染结果时，请在具备相应依赖的环境运行项目脚本并核对回执。只有语法检查通过时，无法确认页面可以运行。

### 开发后运行项目脚本

例如发送「修改 backend/count.js，修改后先运行 node --run check，再运行 unit」。自动范围会在预览中列出常用的项目清单、锁文件、JS 和 TS 配置、Shell 启动文件、批处理脚本和相关辅助程序。请在 Worker 会话里展开命令，核对解释器、目录、参数和退出码。脚本内的文件改动只保留在本次副本，项目修改仍由编辑工具提交。执行过程中需要联网下载的依赖和清单以外的文件不会自动出现。

单个开发 Worker 处理明确的根包 `node --run check`、`test`、`lint`、`typecheck` 或 `build` 请求时，项目脚本和最终单测各有独立回执。源码再次修改后要检查新版本。从子目录运行也能识别根包，但存在更近的 package.json 时该子包的成功不能证明根包通过。非零退出会交回 Worker 排查，结果未确认则停止自动重试。带管道、额外参数、多条脚本、条件式请求及多 Worker 分工按普通工具流程处理。手动范围不会自动增加文件。

单独发送 `/run node --version`、`/run tsc --version`、`/run git --version`、`/run go version` 等[固定版本查询](../../product/composition/src/fixed-probes.ts)时，Worker 在空副本中只运行一次指定查询。只显示能从已核对回执中读出的版本。带附加参数或管道的命令仍走普通流程。

想核对解释器时，可以发 `/shell bash --version`、`/run zsh --version`、`/run powershell --version` 或 `/run cmd.exe /d /c ver`。Windows PowerShell 5 用当前进程的 `$PSVersionTable.PSVersion.ToString()` 读取版本。其他固定查询还支持 pwsh、npx、Yarn、pip、pip3、pytest、Java、GCC 和 G++。使用 `/run mvn --version` 和 `/run gradle --version` 查询构建工具时只认明确标记的版本行，忽略 JVM 版本和欢迎信息。只查询已选环境，不切换执行端。工具缺失、命令失败和版本格式无法确认分别以回执为准。

单独发送 `/run node --test` 时也只执行一次。自动范围会加入已索引且允许读取的项目源码和测试，手动范围沿用勾选清单。测试数量来自 Node 报告，不能证明整个仓库的覆盖率。项目使用 Jest 或 Vitest 等框架时应运行相应项目脚本。Windows 内置环境使用进程内 Node 测试模式，测试文件共享 Node 进程。系统仍在 AppContainer 中隔离整次调用。

只有包清单、脚本或测试文件时，自动模式也能准备终端。比如尚未写入业务源码，可以发送 `/run node --run check` 来执行已有的 check 脚本，或者发送 `/run node --test` 运行现有 Node 测试。没有固定检查入口时，`/test` 不会替你猜测要执行的脚本。命令不会将现有文件设为可写。需要创建源码时请明确目标，例如「新建 src/index.js」。重新扫描后，工作台会按新的源码入口准备检查。

### 一次性伪终端

部分命令行程序要求标准流连接终端。Linux 隔离端提供一次性的 `omni-tty`，需要镜像内的 `script`。Worker 可先用 `command -v omni-tty` 核对，再把程序名、参数和预设输入交给 Bash。例如下方命令会检查输入输出是否连接终端，读取一行并打印结果。

```json
{
  "command": "omni-tty bash -c 'test -t 0 && test -t 1 && read -r line && echo \"$line\"'",
  "stdin": "hello\n",
  "timeoutMs": 10000
}
```

程序的退出码会返回 Worker。输入行应以换行结束。不能在运行中追加按键，不能跨调用保留进程。Windows 内置 PowerShell 使用重定向输入输出。需要 Linux 工具时可以切换到已配对的 WSL2 环境。

### 在 Linux 执行端编译并运行

源码副本位于不可执行的临时存储。使用 Bash 的 `$OMNI_BUILD_DIR` 存放本次构建的可执行文件。该目录由隔离执行端创建并在命令结束时清理，不能作为后续步骤的输入。Cargo 和 Go 的构建临时目录已配置。

```bash
rustc --edition=2021 src/main.rs -o "$OMNI_BUILD_DIR/demo" && "$OMNI_BUILD_DIR/demo"
cargo test --offline
cmake -S . -B "$OMNI_BUILD_DIR/build" && cmake --build "$OMNI_BUILD_DIR/build" && ctest --test-dir "$OMNI_BUILD_DIR/build"
```

以上为独立示例。执行前用 `/tools` 核对镜像，确保源码和构建清单在授权范围内。编译器版本、编译成功、实际运行与测试通过各自需要对应的回执。

### 构建清单和归档工具

新制备的专用 Ubuntu 镜像包含 Ninja、JDK 的 `jar` 和 `javap`、`zip`、`unzip`、`curl` 及常用文件工具。使用 `/run jar --version`、`/run ninja --version` 或 `/run curl --version` 查询实际配对。终端仍然离线。以下命令可在一次 Bash 调用中编译源码、核对入口并运行临时归档。

```bash
set -eu
javac -d "$OMNI_BUILD_DIR" src/App.java src/Value.java
jar --create --file demo.jar --main-class App -C "$OMNI_BUILD_DIR" App.class -C "$OMNI_BUILD_DIR" Value.class
javap -cp demo.jar App
java -jar demo.jar
```

自动范围能识别常见的 `pom.xml`、Gradle 构建脚本、`CMakePresets.json`、Make 片段、Ninja 文件和头文件。它们可作为项目输入，仍需核对运行所需的命令和依赖。缺少 Maven、Gradle 或包缓存时，单有清单无法构建项目。手动范围使用已选文件。临时生成的归档不会自动保存到用户目录。

在自动范围下，直接调用 GCC 或 G++ 编译文件时会加入允许读取的 C/C++ 源文件和头文件。直接使用 rustc 时可读取项目中的其他 Rust 模块。手动范围仍使用已选文件。明确单个源目录的 `/run tar -czf app.tar.gz src`、`/run zip -r app.zip src` 和 `/run omni-pack src app.zip` 只选择该目录下可见且支持的项目输入。命令执行的是获准的源码副本，未包含所有二进制资源、隐藏文件或依赖目录。请勿将其用作完整备份。

### 在 Windows 内置 PowerShell 中打包

先发送 `/tools` 核对功能。即使能启动 `tar.exe`，直接打包也可能被系统拒绝。新版清单会测试创建和读回。需要打包时，可让 Worker 在一次命令内使用以下方法。

```powershell
omni-pack 'src/前端 App' app.zip
omni-unzip app.zip restored
Get-ChildItem -Recurse restored
omni-pack index.js source.tar.gz
tar.exe -xzOf source.tar.gz index.js
```

`omni-pack` 接受一个文件或一个目录。目录按目录内的内容打包。使用系统 ZIP 库，TAR、TAR.GZ 和 TGZ 由原生 tar.exe 转换，要求系统提供该程序。适用于核对项目文件内容，不保证 Unix 文件模式、链接和时间戳原样保留。`omni-unzip` 只接受 ZIP 和一个新目录。路径相对于当前目录，不接受绝对路径或上级目录，不覆盖同名文件。原始 tar.exe 命令仍按用户给的参数执行。临时产物只在这一次隔离命令中可用。

## 工具链怎么查

在 Super 或 Work 发送 **`/tools`**、`/toolchain` 或「检查当前环境的工具链」。使用已授权的终端在空副本运行一次，不读取项目内容。Super 保留 Main 计划步骤，Worker 根据回执直接生成工具清单，不把探测结果交给模型改写。开发 Worker 在正常任务中也可用 `bash` 的 `{"command":"omni-tools"}` 查询当前副本里的工具。

结果按已确认版本、已运行、未找到、启动或检查失败、超时和版本未确认分组。整体退出码 0 表示核对已完成，缺少的工具会单独列出。模型提示和 `/tools` 共用[执行端探测清单](../../coding/core/src/toolchain.ts)。切换环境后请重新查询。只返回基础清单的旧执行端会明确提示还有命令未检测。

- **Bash**　当前 `omni-tools/v5` 检查 48 项，包括编译器、npm/pnpm/Yarn、Python/pytest、Go、Rust、Maven、Gradle、Ninja、JDK、压缩工具、检索工具和 `omni-tty`。伪终端检查会在当次命令内核对三个标准流。镜像中没有某个程序时，清单会标为「未找到」。
- **PowerShell**　当前 `omni-tools/v5` 探测 23 项，可能显示「未找到」。探测范围包括系统解释器、`Get-Command`、Node、TypeScript、Yarn、`omni-ps`、`findstr.exe`、`tar.exe` 和 `curl.exe`。Windows PowerShell 5 的 `curl` 是别名。固定查询 `/run curl --version` 会使用 `curl.exe --version`。其他命令需要原生工具时，请写出 `.exe` 后缀。
- **实际可用性**　确认版本后，可用 `/run` 执行具体检查。比如在 PowerShell 运行 `/run Get-ChildItem -File | Select-Object Name`，在 Bash 运行 `/run find src -type f`。两者都只能看见本次授权副本中的文件。

模型看到的平台提示根据本轮执行端生成。固定检查支持的程序由 CP 的 `fixedPrograms`、已登记平台和实际镜像共同决定。Linux 使用 Node、Python、Go、Rust、GCC/G++ 和 Java。CP12 内部标识 `gxx` 对应命令行的 `g++`。Windows 原生用 Node 运行固定检查和随包 TypeScript 编译器，受管 PowerShell 可以调用清单内的系统命令和项目随附命令，但不会假定 Git、Python、JDK 或用户包管理器已经安装。需要 Linux 编译器或完整 GNU 工具链时，从设置切换到已配对的 WSL2 环境，切换后执行端会重新投影为 Linux Bash。

同一台电脑上的不同配对可能使用不同镜像。让 Worker 在执行任务的副本中按需检查工具。版本查询只能说明当前入口能启动，项目是否能构建还要看实际构建、检查和退出码。

| 当前终端 | 查看可用命令 | 示例 |
| --- | --- | --- |
| Windows PowerShell | `Get-Command node,tsc,cmd.exe` | `tsc --version`、`cmd.exe /d /c echo ok` |
| Linux Bash | `command -v node tsc python3 git rg jq javac` | `python -V`、`tsc --version`、`git diff --no-index a.txt b.txt` |

新建的专用 Ubuntu 环境在制作镜像时加入 zsh、npm、pnpm、Yarn、pytest、Maven、Gradle、pip、Cargo、CMake、CTest 与常用构建工具。默认仍是 Bash。可以发 `/run zsh -fc 'print $ZSH_VERSION'` 或 `/run yarn --version` 核对实际入口。pytest 可用 `python3 -m pytest -q`，Maven 和 Gradle 应使用 `--offline`，Gradle 还应使用 `--no-daemon`。命令只能访问隔离镜像和获准的输入，包管理器可运行脚本和离线检查。构建产物只在同一次命令内可用，多个相互依赖的步骤可以用 `&&` 串联。现有配对不会被自动替换。内置 PowerShell 不会使用其他盘里的包管理器或用户缓存。

新版执行端把已配对的 TypeScript 编译器提供为 `tsc`。Windows 在受管 PowerShell 内提供此函数，并在单次命令的私有目录为 cmd.exe 项目脚本提供 `tsc.cmd`。Bash 在已有镜像缺少入口时调用镜像内的编译器和 Python 3。函数只在当次命令中生效。新构建的 Linux 镜像还提供独立的 `tsc`、`python`、`rg`、`jq`、`patch`、`tree` 和常用文件工具。更新运行时不会自动替换既有镜像。Windows 内置环境不假定已安装 Git、Python、JDK 或 WSL。

当模型给已声明的可选工具传入不合规范的参数时，受管 Worker 可在已确认没有提交、用量已结算的情况下做一次新的决策。持续填错会停下。工具已经执行的失败和回执未知的情况分别按实际回执处理。

执行证据和未覆盖平台见[工程命令复验](../acceptance/OPTIMIZATION.md#o03-与-o06-工程命令复验)与 [R359](../risks/REGISTER.md#r359-命令平台与回执边界)。

## 在会话里确认工具是否实际执行

让 Super 把目标和验证要求一起分派。比如项目已有 `backend/count.py` 和单元测试时，可以发送「请修复 `backend/count.py` 与现有测试不一致的问题，保留原测试。先在 backend 下运行 python --version，确认解释器可用，再读取文件、修改并运行单测。不要委派子代理。」这条示例需要含 Python 的执行环境。

1. 在 Main 查看派工和交付结果。在 **查看 Worker 会话** 中展开命令，核对工作目录和退出码。只有「已请求」时还没有返回执行结果。
2. 如果需要查询进展，Main 可以通过 `list_worker_sessions`、`get_worker_records` 查到 Worker 与任务，再用 `get_worker_activity`、`get_worker_checks`、`list_worker_attention` 核对个人调用、共享检查和待处理问题。查询范围限当前授信项目的已批准快照。
3. 单个 Worker 误把已可写的源码当作新文件时，系统可在创建前重新读取原文件，交给 Worker 重新选择编辑内容。单测已失败时，临时副本里的命令即使成功也不能消除失败。应继续检查同一版本的源码，修改后重新测试，最终以项目保存回执为准。

具体复验方法见[离线模型实测](WEB.md#离线模型实测)。

## 在设置中切换

打开 **设置 → 构建环境**。Windows 默认使用 **PowerShell · 内置**。要运行 Linux 工具，选择 **WSL2 · Bash**，在系统窗口选择已配对的专用安装目录，核对后确认。普通 WSL 发行版或项目目录不能代替配对目录。返回内置 PowerShell 无需寻找安装目录。切换影响本机当前用户的所有项目，先结束在途构建。切换后仍需执行端核验镜像、启动程序、凭据及实时租约。

使用自动范围时，符合条件的开发任务自动获得隔离命令工具。若手动勾选文件，可在有效期下方选中 **允许 Worker 在所选文件的离线副本中运行终端命令**，保存后生效。取消勾选并重新保存即可关闭。它不会使手动范围自动续期或扩大文件列表。切换引擎、项目重新授信或声明被改动后，须重新核对手动范围。

接口字段和版本协商见 [WB 1.45](../roadmap/phase7/CONTRACTS.md#wb-145--工程终端选择)。
