# 第六阶段优化验收记录 · 产品宿主与当前工作台

2026-12-23 · `dev@8ca8a11` 加本地工作树 · macOS 27.2.1 arm64 · Node.js 24.16.0、pnpm 11.25.0、Vitest 4.1.12、Chromium 149.0.7827.55

[串行计划](../roadmap/PHASE1-6-OPTIMIZATION.md) · [评审](../reviews/06-product.md) · [ADR-245](../decisions/README.md#adr-245-本轮工作预检和只读调查) · [产品基线](PRODUCT.md#n162) · [WB 1.19](../roadmap/phase7/CONTRACTS.md#wb-119--本轮预检)

## 目标与兼容评审

让用户在发送前核对本轮要读、要改、要检查的文件和必要额度。受理后，Main 的答复、Worker 记录、实际候选、复验及写回应能逐项核实。单纯理解源码时，用户可以明确选择只读分析，无需运行项目。

对照[阶段表](../roadmap/PHASE6.md)、[固定参考](../legacy/PRODUCT_MATRIX.md)和[产品架构](../architecture/PRODUCT.md)，保留单一产品宿主、认证 SDK、项目授信、原键去重及独立交付。已有工作台消费这些能力。网页无宿主凭据、任意程序入口或新写权限。Main 仍无开发工具，工程事实来自既有受信装配。未复制内核授权、租约或调度状态。

- 新增 [WB19 预检](../../product/composition/src/turn-preview.ts)，按原模式、模型和项目范围计算。旧浏览器可按协商版本继续读原响应。WB 1.18 的新会话默认权限在旧版响应中裁剪。网关拒绝旧版工程入口发起新调查。PD、RT、OW、CP、P15 和历史 WB 锁保留。
- [产品预留](../../product/composition/src/turn-budget.ts)与调度器的工具下限分开。工程预留 262144 Token，只读调查预留 16384，独立复验不新增模型预留。已知用量、在途和未知预留均参与核对。[审批摘要](../../product/composition/src/turn-approval.ts)由受理、核准、桥接、客体、证据读取及恢复共用，保留 PD12 原字段顺序。
- [只读调查](../../product/composition/src/investigation.ts)绑定已索引文件、内容和修订。复用原工程审批类别，工作台单列用途与实际文件。模型只能接收获准快照与本轮输入，无工具、候选或写回。完全权限可自动批准文件发送。只读描述、输入上限和权限说明见[手册](../specifications/WEB.md#发送前核对范围和只读分析)。

## 从问题到验证

| 门槛 | 本轮做法与实测 |
| --- | --- |
| 目标和可行性 | [工程装配](../../product/composition/src/engineering.ts)保留本轮创建或修改意图，已有文件拒绝新建，缺失文件拒绝伪装成修改。文本目标保留中文或阿拉伯数字表达的精确行数，歧义与超限拒绝。两项必改而只检查一项时返回 `TARGET_COVERAGE`，四项必改至少需要 9 次工具、上限 8 次时返回 `TARGET_BUDGET`。直接绕过预览提交同样被拒，无审批、模型请求或预留 |
| 发送失败可恢复 | [工作台](../../interfaces/web/src/turn-preview.tsx)只接受当前输入和模式的查询结果。实测缺文件、截断预检网络请求及按 Enter，均未发出任务。重新核对后仍用原草稿。首次侧栏回归复现消息区高度 652 与 708 px 交替，切换模式期间保留相同输入的预览区域与展开状态后，桌面、窄屏和已有草稿三组各切换 8 次，组内高度分别稳定在 652、423.609375 和 652 px，额外环境读取均为 0 |
| 用户答复与交付 | [浏览器脚本](../../scripts/web-main-ui.test.mjs)实际在 Super 点击发送、批准、读取 Main 一次总结，查看 Worker 的读、改、检查和回报，核对本轮差异 +10，重载后复验、准备、确认写回。磁盘上的临时 `rain.txt` 有 10 行。随后只读分析 `index.html` 与 `rain.txt`，答复列出两个输入，刷新未重复请求。独立[宿主脚本](../../scripts/web-main.test.mjs)另验 Work、目标错配、总结回退、独占创建和撤销 |
| 读取范围与用量 | [临时宿主测试](../../tests/web/setup.test.ts)使用 a、b、c 三个文件，批准后仅 a、b 到达回环模型，工具列表为空。缺失、重复、绝对路径、网址、附加引用、过期修订均拒绝。审批后原件改变返回 `CONFLICT`，模型收到 0 次。额度只有 10000 时，预览和实际受理都拒绝 16384 的预留 |
| 重启和核查 | 成功调查原键重开两次，回到相同答复，累计 1 次请求、21 Token。数据库无任务、Worker、工程执行、候选、交付或票据，原文件不变。断流保留 16384 未知用量、检查点与原始请求。审批可复核且没有执行或交付证据时才允许后续工程。注入相反证据重启后再次阻断。见[恢复判断](../../product/composition/src/build-recovery.ts) |
| 模式和权限 | [模型浏览器脚本](../../scripts/web-model.mjs)原先默认按 Chat 发送，无环境的 Super 会等待超时。现在先断言默认 Super，再显式切换 Chat。设置脚本确认新档案为 Super 和请求批准，设为 Work 和帮我批准后重启，在第二个临时项目读回。会话权限专项在代次 1 → 2 后核查原键两次，旧审批未自动执行，新消息只调用 1 次模型，降权后同步回逐次审批 |

## 命令与证据范围

测试使用独立 HOME、XDG、临时目录及不可用的容器引擎地址。浏览器和产品进程实际运行，工程浏览器测试使用回环模型和合成执行回执，文件写入由产品宿主在临时项目完成。各组有重叠，不累加。无历史任务重发、外部模型调用、真实远端写入或用户登录项变更。

- `pnpm run check:product` 通过，架构组 7 文件 35 项。`pnpm run test:product` 78 通过、9 项平台条件跳过。产品恢复、操作、交付与工作台设置、恢复的定向组合 5 文件 28 项通过。
- `pnpm run check:web` 通过，WB 1.0–1.19、回执、权限、目录和架构均核对。架构覆盖 76 层、75 包、528 文件。WB 1.19 的 98 个动作对应 Schema 指纹 `98614bd00ecc533f07a46c173effe1144ff8d935058c9dcb70dfdc4d9ab2c73c`。
- 工作台构建 `e02d0d3094c870be475f2b96df47730ab673f4675221ba9d53948077e8e22dc8`。`pnpm run test:web-main`、`pnpm run web:permissions`、`pnpm run web:sidebar`、`pnpm run web:model`、`pnpm run web:setup` 和 `node scripts/web-setup.mjs --empty` 全部通过。两次设置检查均为零模型请求、零工程执行。`pnpm run web:smoke` 通过 10 组，`pnpm run test:web-arcs` 选定的协作编辑器浏览器用例通过，4 项被该脚本的用例筛选器排除。

以下命令在本轮未提交的工作树中得到 133 个文件及 SHA-256 `61ad02ad9945196875580f53268bb811cac5b551368c92e9e87b9e4c05e66e6d`。范围包含指定路径中的已有改动及新文件，用于标识一起测试的内容。文档、构建产物和其他阶段的独立清单另计。

```sh
git ls-files -z --modified --others --exclude-standard -- product interfaces/web services/web tests/web 'scripts/web-*.mjs' scripts/product-inventory.mjs | node --input-type=module -e '
import { readFileSync, existsSync } from "node:fs"
import { createHash } from "node:crypto"
const names = [...new Set(readFileSync(0,"utf8").split("\0").filter(p => p && existsSync(p)))].sort()
const hash = createHash("sha256")
for (const p of names) hash.update(p).update("\0").update(readFileSync(p)).update("\0")
console.log(names.length, hash.digest("hex"))
'
```

## 全量复验与结论

首轮 `pnpm run verify` 退出码 0，1244 项通过。补充旧偏好迁移用例、权限提示与浏览器设置回归后，复跑首先报风险表指向尚未写入的本记录。补齐记录后从头复跑，**最终退出码 0，137 个测试文件通过、8 个跳过，1245 项通过、40 项跳过**。包含 19 个 Web 文件的 334 项。跳过项为内核隔离集成 4、恢复 1、容器 6、Runtime 与 OWA 崩溃各 1、工程 18、产品平台 9。单独的浏览器专项不计入这 1245 项。

从协议、格式、静态检查、架构、类型、构建、测试到末尾的运行时、调度、工程、产品和网页短测均完成。工作台主 JS 503.18 kB，gzip 166.59 kB。另核对 `pnpm run check:docs` 与 `git diff --check`。**第六阶段本机门槛通过。** 结果限于上述环境和能力，保留 N162 历史归档及第七阶段的正式验收条件。

## 剩余风险与回退

产品标准修改仍要求单文件小于 3600 字节。配置套件能提供声明范围，实际行为仍要独立验证。没有对大型多包工程、跨主机并发写、专用 Linux 容器、VZ、WSL2、真实供应商、真机断电、发行包或长期稳定性作出新的通过结论。Vite 提示主工作台 JS 产物超过 500 kB。详见 [R245](../risks/REGISTER.md#第六阶段产品预检和只读分析)。

升级时将静态资源、网关、SDK 校验器、守护进程、项目宿主及工程执行端按同一版本装配。回退先停止新受理，按原键核对外发、未决用量、隔离停止与交付。保留原项目库、审批摘要、候选、回执及既有凭证记录。旧浏览器不补发调查，旧宿主不能接管新版在途任务。不得以重新发送替代核查。
