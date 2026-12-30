# 工程开发与验证规范

N02 · 1.0 · [进度与确认](../roadmap/PHASE1.md) · [工具链选择](TOOLCHAIN.md) · [验收记录](../acceptance/N02.md)

## 日常验证

开发以改动对应的单元测试为主。涉及真实执行时按需补短时集成测试，比较操作效果与停止证明。耗时压力和长稳只在正式上线前按[专项规程](SANDBOX_BASELINE.md)手动执行，不纳入开发阶段或日常 CI。

## 启动工作区

在仓库根目录使用 [锁定的 Node.js](../../.node-version) 与 [根清单](../../package.json) 指定的 pnpm。复现实验采用 Node.js 24.16.0 和 pnpm 11.25.0。`engines.node` 给同一 LTS 线保留后续补丁空间，正式验收按精确版本复跑。

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile --ignore-scripts
pnpm run verify
```

先核对版本，特别留意桌面应用内置的包管理器。安装时需要访问软件源或已填充的缓存。安装完成后，构建和测试均可在本地执行。测试使用系统临时目录，路径含空格和中文。平台试验要求本地文件系统支持硬链接、进程间锁和关闭句柄后的文件替换。

## 选用命令

| 命令 | 何时运行和检查内容 |
| --- | --- |
| `pnpm run build` | 工作区包按依赖顺序用 tsc 构建 ESM、声明及映射，产物放在各自的 `dist/` |
| `pnpm run typecheck` | 单独检查各包，再检查工程脚本、根测试和 Vitest 配置，不写构建产物 |
| `pnpm run format` | 用 Biome 改写 JS、TS 与 JSON 系列文件，提交前检查差异。Markdown、YAML 和锁文件保持原格式 |
| `pnpm run format:check` / `pnpm run lint` | 只读格式检查与静态检查，警告或错误使 lint 失败 |
| `pnpm run check:docs` | 运行 N00、N01、N05 设计资料检查。旧仓符号和三个上游快照可按[首页](../../README.md)另行只读核对 |
| `pnpm run check:sandbox` / `pnpm run test:sandbox` | 检查 SB01–SB12 的本地引用、类型生成与独立兼容锁，独立验证沙盒契约与拒绝用例 |
| `pnpm run check:arch` | 检查包依赖、源码解析结果、私有路径、平台访问和文件循环 |
| `pnpm run test:unit` | 临时目录生命周期、CI 工作流结构和临时工程正反例 |
| `pnpm run generate` | 从本地版本化 Schema 和状态表生成协议类型、路由、默认值及状态边，修改后审阅 Git 差异 |
| `pnpm run check:protocols` | 校验所有 Schema、检测生成漂移、比对兼容锁并运行双向兼容样例。详见 [协议实现](../protocols/IMPLEMENTATION.md) |
| `pnpm run test:contracts` | N02 工具试验与 N03 帧、类型、状态、行为、替身、恢复和演进检查 |
| `pnpm run test:platform` | 双时钟、SQLite 双进程独占、崩溃重开、回滚及副本切换 |
| `pnpm run kernel:smoke` | 构建工作区并通过 SDK 独立运行一次内存模拟计数，断言清理结果 |
| `pnpm run test tests/integration tests/security tests/resilience` | 运行内核专项测试，包括 SQLite 存储契约、插件卸载、审计和 C01–C08 的 24 个子进程 |
| `pnpm run test tests/performance --reporter=verbose` | 输出 [固定负载及同步写延时](BASELINE.md) 数据，连同平台、构建提交与环境归档 |
| `pnpm run test` | 先构建再运行全部 Vitest 测试。追加相对路径可定位到一个文件 |
| `pnpm run verify` | 顺序执行资料、协议、格式、静态、架构、类型、构建和全部测试。任一步失败即停止 |
| `pnpm run check:clean --fresh-store` | 用 Git 和 tar 导出已提交的 HEAD，在临时空包存储中安装，执行完整检查、三次反例、还原复验。去掉参数可复用 pnpm 缓存 |

`check:clean` 只覆盖当前提交，不包含未提交文件。导出目录不带 `.git` 或本地依赖。脚本使用独立目录，分别写入类型错误、核心直连 SQLite、主动抛错的测试，逐次检查失败码和对应诊断。最后校验锁文件未改动，清除临时目录。日常变更先在原工作区运行 `verify`，避免只测到前一次提交。

## 新增或修改模块

1. 先按 [职责](../specifications/MICROKERNEL.md) 和 [依赖表](../architecture/DEPENDENCIES.md) 确定归属。前置节点技术验收通过后，按当前节点的范围建立工作区包。根项目只持有工具和测试入口，首次使用新模块时再创建目录。
2. 每个组件目录最多一个工作区包，声明唯一的 `@omnioperator/…` 包名、`private: true`、`type: module`、`build` 和 `typecheck`。根 [工作区配置](../../pnpm-workspace.yaml) 声明包路径。参考 [测试支持包](../../testing/package.json) 的构建结构，只有平台相关的包才按需启用 Node 类型。
3. 包内相对导入使用 NodeNext 的 `.js` 后缀。跨包通过包名和 `workspace:*` 声明依赖。源码只经 `src/index.ts` 对外，工作区类型入口指向该文件，ESM 运行入口指向 `dist/index.js`。禁止从生成目录、别名或私有文件旁路访问。需要更多公开入口时先变更规则和正反例。
4. 继承 [严格配置](../../tsconfig.base.json)。显式区分缺失、undefined 和 null，按类型导入。禁止以 `any`、跳过第三方声明检查或整体关闭规则来掩盖类型错误。生成的数据类型从权威 Schema 产生，业务行为依赖显式端口。
5. [源码检查器](../../scripts/check-architecture.ts) 读取 [N00 与 N05 共用的依赖表](../architecture/DEPENDENCIES.md)，按最近的 tsconfig 和 TypeScript 模块解析结果追踪真实路径。类型、再导出、动态导入、包清单同受约束。项目文件不允许符号链接。脚本与测试配置在运行图之外，运行图导入它们会失败。未解析的引用、变量模块名、未分类源码及循环都会报错。
6. 检查器对纯逻辑层禁用 Node 内置模块及一组平台全局标识。该检查是语法和路径检查，局部同名可能触发诊断，第三方包内部行为、动态求值和公开类型间接泄漏仍需审阅。任何边界调整都要扩充 [允许及拒绝样例](../../tests/architecture/dependencies.test.ts)。

## 测试与复核

- 测试文件按职责放入 `tests/<类别>/*.test.ts`。每次先构建工作区包，拒绝没有用例的空运行。测试支持包只供测试使用，测试不得依赖旧仓、开发者主目录、模型或远程业务服务。
- 对外行为至少包含正常、拒绝、边界断言。副作用额外记录派发次数、结果证据、占用和清理。故障注入必须限定在测试进程或临时数据上，使用明确切点，避免依赖固定等待时长。
- 提交前查看 Git 差异，排除本地配置、密钥、数据库、依赖和构建产物。按 `类型(节点): 变更目的` 组织可独立复核的提交。保留失败原因、复现命令和修复后的证据。
- [CI](../../.github/workflows/ci.yml) 仅按需手动触发。日常提交在本地运行检查。推送、拉取请求和定时任务均不会启动此工作流。准备节点验收或确需跨平台复核时，先核对目标提交是否已有可用结果、正在运行或排队，避免重复启动。
- 在 `optimize` 的三平台矩阵中，若 GitHub 明确报告 macOS 15 ARM64 运行器容量不足，可手动选中 `macos_26`，或执行 `gh workflow run ci.yml --ref optimize -f macos_26=true`。这只将 Darwin 作业改到官方标准 macOS 26 ARM64 镜像，使用相同的版本、架构检查和全部步骤。默认仍为 macOS 15。分别记录原任务和新任务对应的系统与提交。
- 在 [GitHub Actions](https://github.com/chenfengyimei/OmniOperatorCode/actions/workflows/ci.yml) 选择 Engineering checks → Run workflow，确认分支后手动启动一次。也可在仓库根目录使用 `gh workflow run ci.yml --ref main`。工作流使用一个并发组，保留正在执行的验收。失败时先检查日志并在本地排查，再决定是否只重跑失败作业。
- 一个工作流包含三个独立的平台作业，固定 Action 提交并只读检出。按 [托管运行器清单](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) 选择标签，核对实际系统、架构和 Node 版本。每个平台执行一次冻结安装、`pnpm run verify` 和独立驱动。全量验证直接记录固定负载数据。验收要求同一提交的三个作业全部通过。
- 记录验收时关联不可变提交、环境、命令、断言、未验证部分、风险编号和确认依据。复验已确认节点时追加记录。里程碑、包、协议、存储格式独立编号，私有测试包的 `0.0.0` 不产生兼容承诺。正式发布须经过对应阶段确认、[版本治理](../protocols/GOVERNANCE.md) 与证据归档。

## 所有者署名与双仓推送

所有者工作区使用仓库级 `user.name`、`user.email` 和 `user.useConfigOnly=true`。作者和提交者均使用「尘风」及本人确认可公开且两端均绑定的邮箱。GitHub 登录名为 `chenfengyimei`，Gitee 登录名为 `chenfengloveyuri`。两端各自认证，共用一份 Git 提交。不要把凭据写进远端地址或项目文件。

当前工作区的本地 `pre-commit` 钩子会拦截与所有者确认值不符的作者或提交者。新克隆不会继承本地配置和钩子，代所有者工作前需核实并恢复。保留其他贡献者的原始历史，不代替他人署名。

默认推送远端为 `origin`。GitHub 和 Gitee 分别通过 `origin`、`gitee` 读取。两个远端各配置以下两个 [Git 推送地址](https://git-scm.com/docs/git-config#Documentation/git-config.txt-remoteltnamegtpushurl)，日常只执行一次推送。

- `https://github.com/chenfengyimei/OmniOperatorCode.git`
- `https://gitee.com/chenfengloveyuri/OmniOperatorCode.git`

日常开发在 `dev` 上提交。每次推送都将同一提交同步到 `main`。每完成一项改动、模块或功能节点，立即提交并双仓推送到 `dev`、`main`，不积压未提交改动。提交前对照姓名和邮箱，提交后核实两个地址、分支历史和预检输出。以下命令在 `dev` 上执行。

```sh
git var GIT_AUTHOR_IDENT
git var GIT_COMMITTER_IDENT
git remote get-url --push --all origin
git merge-base --is-ancestor refs/heads/main refs/heads/dev
git ls-remote --exit-code origin refs/heads/dev refs/heads/main
git ls-remote --exit-code gitee refs/heads/dev refs/heads/main
git push --dry-run --atomic origin refs/heads/dev:refs/heads/dev refs/heads/dev:refs/heads/main
```

确认本地和两端均可快进后执行一次推送。`--atomic` 使每个托管端的两个分支一起更新，两个托管端各自处理。成功后从本地 `dev` 快进未检出的 `main`，保持当前工作区在 `dev`。如果另一工作区已检出 `main`，在该工作区核实本地改动后用 `git merge --ff-only dev` 快进。核对本地和两个远端各有两个分支，六个提交号全部一致。

```sh
git push --atomic origin refs/heads/dev:refs/heads/dev refs/heads/dev:refs/heads/main
git fetch --no-tags --no-write-fetch-head . refs/heads/dev:refs/heads/main
git rev-parse refs/heads/dev refs/heads/main
git ls-remote --exit-code origin refs/heads/dev refs/heads/main
git ls-remote --exit-code gitee refs/heads/dev refs/heads/main
```

本机可通过 `includeIf "onbranch:dev"` 为 `origin` 设置上面两条默认推送映射。显式指定单个分支的 `git push origin dev` 会覆盖默认映射，新克隆也不会继承本地配置，日常按上述双分支命令执行。单端失败时保留成功端，排查权限或网络后补推原提交。若分支存在独有提交，先核对并保留独有历史。禁止强推或创建空提交来触发同步。

## 阶段技术快照

`microkernel` 固定[第一阶段微内核](../acceptance/N04.md)，`sandbox` 固定[第二阶段独立基础系统](../acceptance/N17.md)。`agent-runtime` 固定[第三阶段通用运行时](../acceptance/N32.md)。`owa` 固定[第四阶段 OWA 与 ARCS](../acceptance/N64.md)。`coding-pack` 固定[第五阶段模型与编程能力系统](../acceptance/N112.md)。`omnicode` 固定[第六阶段本地开发预览](../acceptance/PRODUCT.md#n162)。六个分支均不加前缀或版本号。每个快照在 GitHub 与 Gitee 必须指向相同的提交。后续维护在 `dev` 进行并同步到 `main`，禁止向快照合并、移动或删除快照。各阶段验收记录给出联验提交和非文档路径比对命令。

所有者当前工作区使用本地 `reference-transaction` 与 `pre-push` 钩子防止误移动、误删或更新快照。作用域仅为 `refs/heads/microkernel`、`refs/heads/sandbox`、`refs/heads/agent-runtime`、`refs/heads/owa`、`refs/heads/coding-pack` 和 `refs/heads/omnicode`，不限制 `main`。`sandbox` 和 `owa` 也用作目录名，核对分支请使用完整引用。钩子不会随克隆传播，也不能阻止在托管平台或其他工作区直接改动分支。核查时逐一读取本地和两个远端的提交号。

## 第三阶段交付检查

RT 进度只查[阶段表](../roadmap/PHASE3.md)。修改运行时前按[分层表](../architecture/DEPENDENCIES.md)和[RT 协议](../protocols/runtime/README.md)检查边界，先跑相关专项。生成器由 SB 和 RT 共用，分别核对旧类型、状态表与兼容锁。公开入口另由 TypeScript 声明指纹检查。保留原登记，禁止以覆盖基线通过检查。运行时源代码不导入测试驱动或上层业务。真实工具只能使用可信端绑定的 Kernel SDK。

按[手册](../specifications/AGENT_RUNTIME.md)区分离线模拟、回环传输、原生子集、容器全链路与显式模型联测。签发阶段结论须复核两端冻结引用、开发主线提交和手动 CI 记录。第三阶段已由所有者确认，`agent-runtime` 与既有快照同等保护。仓库不保存联测密钥、沙盒目录和会话数据库。

## 第四阶段开发验证

先查[阶段表](../roadmap/PHASE4.md)、[职责与威胁](../architecture/OWA.md)、[协作边界](../architecture/ARCS.md)和[接口清单](../specifications/OWA_API.md)。锁定工具链下运行下表各命令，统一前缀为 `pnpm run`。

| 影响 | 选择命令 |
| --- | --- |
| 协议及声明 | check:owa、check:arcs、check:domains、check:arch。Schema 改动先 generate，再核对生成物、合法状态边及历史兼容性 |
| 调度和治理 | test:planning、test:scheduler、test:governance、test:domains、test:intervention |
| 协作、通知与恢复 | test:arcs、test:communication、test:owa-recovery |
| 本机离线整体验证 | test:owa、arcs:smoke、owa:smoke、verify |
| 开发基线 | owa:baseline。记录环境、分位数和负载，见[短测方法](../acceptance/OWA_BASELINE.md) |
| 实际隔离 | 在专用 Linux 环境显式执行 test:owa-integration，复核写入计数、原键、停止与容器差集 |
| 真实模型 | 仅在本地显式执行 owa:live。不得把供应商密钥和联测加入 CI |

接口修改先核对调用者与兼容锁。现有锁只读。变更扩展端时同步检查加载图、跨层拒绝用例与声明差异。故障验证按[切点表](../acceptance/OWA_FAULTS.md)区分模拟、存储重开、实际子进程和物理效果。工程代码、验收记录和归档的提交不同，手动联验只认 GitHub 运行记录内的完整受测 SHA。仅文档差异可复用结果。第四阶段已由所有者确认，后续开发和修复在 `main` 进行。

## 第五阶段开发验证

从[阶段表](../roadmap/PHASE5.md)和[运行手册](../specifications/CODING.md)确认受影响的系统。常规开发先构建受影响的包和依赖，再运行目标 Vitest 文件。模型和工程核心不允许反向访问宿主装配。输入投影、私有候选重开、K16 登记和 RT 结果投影均需正反向架构用例。

- 协议变更运行 `pnpm run generate` 并复核变动，`pnpm run check:engineering` 复算 Schema、类型和声明。新公开入口需要单独的版本和指纹，保持历史锁不变。
- 第五阶段归档基线包含[工程场景](../acceptance/CODING_SCENARIOS.md)及[短测](../acceptance/CODING_BASELINE.md)。回归保留 `pnpm run verify`。锁定依赖变化时用已提交快照运行 `pnpm run check:clean --fresh-store`。
- 不把宿主凭证、参考仓库、用户工作目录或 Git 配置作为测试输入。真实模型与真实容器单独报告。只有人工 workflow_dispatch 可以触发三平台 CI。相同源码不因更新验收文字重跑。

## 第六阶段复验

- 默认 `pnpm run verify` 包含本机操作协议锁及独立子进程退出测试。先运行 `pnpm run product:build`，使用 `pnpm run test:product-host-fault` 可单独重现。临时档案独立，不使用用户进程或登录项。
- 手动三平台联验保留默认关闭的 product_linux 选项。仅在需要原生 Linux x64 证据时在 main 显式启用。Ubuntu 步骤独立报告安装、自检及离线容器矩阵。已取得 macOS 与 Windows 证据后，如修改仅影响 Linux 工程验收，可在 main 同时显式指定 product_linux 与 linux_recheck 复验 Ubuntu。普通 CI 不传入专用环境。托管 macOS 在 main 可使用临时钥匙串、随机测试值及本机 TLS 服务。所有 CI 均禁止注入用户凭证、调用实网模型或执行远端发布。
- 专用环境按[产品手册](../specifications/PRODUCT.md)准备后，分别使用 `pnpm run product:platform-lab` 与 `pnpm run product:candidate <解压目录>`。复验范围、指纹和未测场景保留在[验收记录](../acceptance/PRODUCT.md)。

仅修复 Windows 专项问题且其他平台已留证时，在 main 手动选择 windows_recheck 并保持两个 Linux 选项关闭。该作业复用完整安装、verify 和独立内核步骤，保留先前的失败链接。Windows 与 Linux 选项冲突时回到默认矩阵。影响通用产品逻辑时仍按原规则完整联验。

优化分支按 [ADR-384](../decisions/README.md#adr-384-优化分支专用-linux-复验)复验 Linux x64。在 `optimize` 上同时手动选择 `product_linux` 和 `linux_recheck`，保持两项 Windows 开关关闭。仅选一项或发生平台冲突时，`optimize` 保留三平台普通检查，不开启专用引擎。专用作业先运行原有完整检查，随后在本次 GitHub 托管的空环境执行产品安装和隔离矩阵。未执行的步骤不得计入通过。

仅需核实 Windows 原生工作台时在 `optimize` 手动选择 `windows_native`，保持 Linux 与 Windows 复验选项关闭。额外选择 `windows_install` 后，才在该次 GitHub 托管的临时运行机生成本地测试签名的 NSIS 包并做当前用户安装、Electron 首次启动和卸载检查。普通 CI 不安装应用，脚本拒绝在开发机或自托管运行机执行。安装测试不会将产物上传或发布。
