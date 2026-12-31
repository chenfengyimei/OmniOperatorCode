# 工具链选型与升级记录

N02 · 1.0 · [操作指南](ENGINEERING.md) · [本次实测](../acceptance/N02.md) · [架构决策](../decisions/README.md)

## 版本与安装

精确的直接依赖以 [根清单](../../package.json) 为准。完整解析结果与补丁哈希见 [锁文件](../../pnpm-lock.yaml)。下表是 N02 试验时的版本快照。第三方许可取自所装包的清单或上游声明，发行前还需按实际分发内容复核。

| 用途 | 版本与许可 | 选择与成本 |
| --- | --- | --- |
| 运行时 | [Node.js 24.16.0](https://github.com/nodejs/node/blob/v24.16.0/LICENSE)，MIT 及随附许可 | LTS，直接执行可擦除类型的工程脚本，无额外 TS 启动器 |
| 存储试验 | [node:sqlite](https://nodejs.org/download/release/v24.16.0/docs/api/sqlite.html)，本机 SQLite 3.53.0，[上游公共领域声明](https://sqlite.org/copyright.html) | 随 Node 提供，无独立驱动构建。升级 Node 需连同 SQLite 行为复测 |
| 安装与组织 | [pnpm 11.25.0](https://github.com/pnpm/pnpm/blob/v11.25.0/LICENSE)，MIT | workspace 链接、全仓锁文件、冻结安装、严格 peer 与 engine 检查 |
| 编译 | TypeScript 6.0.3，Apache-2.0。@types/node 24.13.6，MIT | ES2024、NodeNext、严格可选属性和索引访问，复用编译器 API 检查模块路径 |
| 静态与格式 | @biomejs/biome 2.6.10，MIT OR Apache-2.0 | 使用平台原生 CLI，统一缩进、换行、格式和静态检查 |
| 测试与工作流 | Vitest 4.1.12，MIT。yaml 2.9.1，ISC | Node 环境运行测试，用 YAML 解析器断言矩阵和命令。静态解析无法证明远程工作流成功 |
| 结构校验 | Ajv 8.20.0，MIT | 试用 JSON Schema 2020-12 与严格模式，仅编译受控 Schema，不转换值、不加默认值、不删除未知字段 |
| 类型生成 | json-schema-to-typescript 16.0.0，MIT | 仅在开发期使用。禁用外部引用，生成结果重复比对后交由严格 TS 消费 |
| 原始输入观察 | jsonc-parser 3.3.1，MIT | 访问器保留解码后的键和原始数字位置。严格 JSON 入口需禁止注释、尾逗号和容错放行 |

当前第三方依赖全在工程开发侧。工作区唯一的内部包 `@omnioperator/testing` 没有运行时依赖。本机冻结安装使用 69 个外部包，`node_modules` 在本次磁盘上约 168 MiB，随文件系统和共享存储变化。Vitest 通过 Vite 8.4.2、Rolldown 1.4.0（均为 MIT）等工具加载测试。锁中也含 Lightning CSS 1.33.0（MPL-2.0）。Biome、Rolldown 和 Lightning CSS 有平台预编译包，保留可选依赖，分别在目标架构安装。此次使用 `--ignore-scripts` 完成安装，无需编译原生扩展。

### 严格类型声明补丁

`@apidevtools/json-schema-ref-parser@11.9.3`（MIT）由类型生成器引入。其 `getNewOptions` 的默认泛型把可选项显式展开为可能含 undefined，启用 `exactOptionalPropertyTypes` 会产生 TS2344。通过 [pnpm 单行补丁](../../patches/@apidevtools__json-schema-ref-parser@11.9.3.patch) 令默认类型同时满足 `ParserOptions<S>` 约束。只触及 `dist/lib/options.d.ts`，保留运行时实现和完整声明检查。升级时先在分支去掉补丁与配置，重新生成锁文件，运行 `typecheck`、`test:contracts` 和干净验收。上游通过后一起删除补丁。跟踪项为 [R11](../risks/REGISTER.md)。

## 原型的结论和边界

### 编码与类型

[工具链样例](../../tests/contracts/toolchain.test.ts) 使用单个闭合对象、可选字符串和本地 `$ref` 整数。对相同 Schema 两次生成并比对文本，用正例和 `@ts-expect-error` 检查消费代码。TypeScript 的 number 接受 1.5，运行时的 integer 拒绝它。静态类型也不能兜住非字面量的额外字段，接收数据仍须逐层检查。

原始字节可在解析对象前使用致命错误模式的 UTF-8 解码器，并显式保留 BOM 供拒绝。访问器可识别转义后的重复键、指数、小数、负零和失真前的大整数，并在第 17 层中止递归。N03 要实现 [P01](../protocols/P01.md) 的全部长度、字符、深度、项数、规范编码和版本判定。类型生成器的声明沿用较早的 Schema 类型，此处只证明样例覆盖的子集。增加组合关键字或跨文档引用前须增加等价性测试并限制引用范围。

### 持久化与平台

[驱动试验](../../tests/platform/sqlite.test.ts) 用 `journal_mode=DELETE`、`synchronous=FULL` 和 [独占锁模式](https://sqlite.org/pragma.html#pragma_locking_mode) 持有连接，显式启动独占事务并检查提交间竞争。进程终止后重开核对完整性和数据。副本迁移用 `VACUUM INTO`，在副本上试验 DDL、内容与 `user_version` 回滚，检查通过后替换测试选择文件。正式方案需证明独占范围覆盖切换前后、目录持久性、失败回退和新写入后的核查。别名试验只覆盖并发锁竞争，不能据此允许多路径访问同一回滚日志。

同步 SQLite 调用可能阻塞事件循环。K09 需保持短事务，测量写队列、锁等待、提交时延和磁盘压力，并在 [P12](../protocols/P12.md) 边界内决定是否把数据库操作移至专用执行环境。无法证明独占时拒绝启动。该试验没有引入生产表、存储适配器或旧项目迁移。

[双时钟试验](../../tests/platform/clock.test.ts) 读取 `Date.now()` 和 `process.hrtime.bigint()`，检查单位转换和一次事件循环间的单调性。休眠、重启、回拨和可信度判定留给 [P20](../protocols/P20.md) 的后续测试。

## N03 运行依赖增量

[协议包](../../protocols/package.json) 直接依赖 Ajv 8.20.0、jsonc-parser 3.3.1 与 @noble/hashes 2.5.0。前两项沿用已验证版本，新增包清单声明 MIT，本次只调用 SHA-256 和十六进制转换。选用纯 JavaScript 实现以保持同步、无 Node 内置模块导入，三个既有指纹向量与独立复算一致。运行时使用标准 TextEncoder 和 TextDecoder，编译器以 ES2024 加 DOM 类型描述这些接口。测试包额外引入 Ajv 验证计数能力。全仓冻结安装在本机共 70 个外部包，未引入新增原生编译步骤。

json-schema-to-typescript 保持开发期使用。N03 在临时归档移除 11.9.3 补丁并重建临时锁文件，类型检查仍报 TS2344。保留补丁，详见 [N03 复核](../acceptance/N03.md)。以上是 N02 之后的增量，前文保留选型时的环境快照。

## N04 工作区变化

新增 contracts、core、services、sdk、composition、storage、platform、diagnostics 八个本地私有包。包间依赖使用 `workspace:*`，外部依赖版本与补丁不变。SQLite 使用已验证的 `node:sqlite`。运行时只有存储适配包导入驱动。手动 CI 保留冻结安装和全量检查，随后执行独立驱动。Vitest 在 GitHub Actions 中使用详细报告，直接保留全量检查中的短时负载数据，避免重复采样。复现条件见 [N04 复核](../acceptance/N04.md)。

## 升级与回退

1. 为每次升级记录动机、当前和目标版本、许可、原生依赖与受影响的协议。一次只调整相关联的工具组。同步核对 `.node-version`、清单、工作区策略、补丁、锁文件和 Actions 固定提交。
2. 用精确版本更新并审阅锁文件差异。不得用手改哈希或整体放开安装脚本修复安装失败。需要新增原生构建时单独评审平台成本。
3. 依次运行开发检查、干净副本验收和三平台矩阵。生成工具调整时比对类型与双向样本。运行时调整时复验锁、迁移、清理与崩溃。失败保留诊断和原基线，记录在风险表。
4. 回退时配套还原清单、工具版本、补丁和锁文件，重新冻结安装并复跑。工程工具回退不赋予旧程序改写高版本数据库的权限。正式持久化格式变更另按 P12 处理。

## Agent Runtime 工作区

N19–N32 新增 17 个 rt 工作区包。沿用 Node.js 24.16.0、pnpm 11.25.0、TypeScript 6.0.3、Vitest 4.1.12、Ajv 8.20.0 与 jsonc-parser 3.3.1，没有新增外部依赖版本或原生插件。RT 适配器按类型依赖已绑定 Client。SQLite 和 HTTP 传输使用固定 Node 运行环境。SB 与 RT 共用生成工具，分别校验版本和兼容锁。`test:runtime` 专用配置允许干净检出后直接构建运行时，`test:runtime-integration` 构建实际隔离装配。原 CI 手动入口不变。

## 第八阶段桌面宿主

锁定 Electron 45.8.2，仅作为 app-shell 的开发依赖。沿用 pnpm 的 `--ignore-scripts`，普通安装不下载 Chromium。开发机显式运行 `pnpm run app:setup`，通过锁定包的官方安装器及其校验表下载当前平台二进制。生产包内置固定 Node 24.16.0，禁止将 Electron 内置 Node 当作产品守护进程。升级需要重新验证沙盒预加载、签名与安装包，供应链检查覆盖锁文件及独立运行时。

A7 锁定 electron-builder 26.18.0（MIT）为分发工具，仅用于开发期显式生成 DMG、NSIS 与 AppImage。新增打包、压缩、签名工具和可选的传递依赖，保留冻结安装与禁用生命周期脚本。Electron 与 Vite 的可选 peer 解析随锁文件更新。打包时可能下载平台 Electron、图标、安装器和磁盘镜像工具。普通验证不运行打包或发布。升级时复核传递依赖弃用提示、平台工具、原生签名和安装后的完整性。回退时配套恢复 app-shell 清单、锁文件与打包脚本。

## 专用 Ubuntu 镜像中的命令工具

[制备脚本](../../scripts/build-engineering-fixture.sh)只在专用环境准备镜像时下载发行包。运行项目时不读取宿主缓存、项目依赖或凭据。保留上游许可与通知，更新时重新核对来源、许可、摘要及离线执行结果。仓库的 pnpm 锁和运行时依赖图保持不变。

| 工具 | 来源和完整性 | 隔离执行 |
| --- | --- | --- |
| npm 11.13.0、pnpm 11.25.0、Yarn 1.22.22 | npm 官方归档，分别使用 Artistic-2.0、MIT、BSD-2-Clause，固定 SHA-512 | 由固定的 Node 24.16.0 启动，不运行安装脚本 |
| Maven 3.9.11、Gradle 8.14.3 | Apache 和 Gradle 官方二进制发行包，Apache-2.0，分别固定 SHA-512、SHA-256，重定向只允许 HTTPS | 使用 OpenJDK 21 和临时目录，Gradle 使用当次构建目录的独立缓存，默认关闭常驻守护进程 |
| pytest、pip、CMake、Cargo、zsh | Ubuntu 24.04 发行版软件包，使用系统签名的索引，实际版本随制备日期而异 | Python 从指定包的文件清单复制模块和元数据，命令入口统一使用镜像内的 Python 3 |

参见 [O10-F](../acceptance/OPTIMIZATION.md#o10-f-项目脚本与镜像工具) 与 [O10-Z](../acceptance/OPTIMIZATION.md#o10-z-隔离工具链与版本查询)。既有镜像不会随运行时同步而替换。
