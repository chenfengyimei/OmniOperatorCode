# Agent Runtime 1.0 独立运行手册

[边界](../architecture/RUNTIME.md) · [协议与行为](../protocols/runtime/README.md) · [节点登记](../roadmap/PHASE3.md) · [接口清单](RUNTIME_API.md) · [短时基线](../development/RUNTIME_BASELINE.md)

用锁定 Node.js 24.16.0 和 pnpm 11.25.0。首次执行 `pnpm install --frozen-lockfile --ignore-scripts`，`pnpm run check:runtime` 核对 RT 数据、状态边、端口和公开声明，`pnpm run test:runtime` 用独立配置构建并验证运行时。真实隔离的两份套件由 `pnpm run test:runtime-integration` 及全量 `verify` 单独覆盖，`pnpm run runtime:smoke` 演示独立内存会话。独立驱动禁止加载内核、Sandbox 和业务实现。模型、上下文、工具、Worker、恢复专项分别为 `test:model`、`test:context`、`test:tools`、`test:worker`、`test:runtime-recovery`。CI 只手动启动，运行 verify 包含离线驱动。

## 可信宿主最小示例

执行构建后，仓库根目录 ESM 程序可使用以下代码。生产宿主须提供受信目录和按模型配置的实际价格。示例只允许内存演示。

```js
import { createRuntime } from '@omnioperator/rt-composition'
import { gateway } from '@omnioperator/rt-gateway'
import { defaults } from '@omnioperator/rt-budget'

const model = 'offline'
const source = {
  model,
  async *stream() {
    yield { kind: 'text', text: 'OK' }
    yield { kind: 'end', finish: 'stop' }
    yield { kind: 'usage', usage: { input: 4, output: 1, cached: 0, reasoning: 0 } }
    yield { kind: 'done' }
  }
}
const runtime = createRuntime({ memory: true })
try {
  const agent = await runtime.createAgent({
    id: 'demo',
    identity: { spaceId: 'local', principalId: 'demo' },
    gateway: gateway(source, { binding: 'offline-v1', allow: req => req.model === model }),
    config: {
      definition: { id: 'demo', revision: 1, model, system: 'Reply once.', tools: [] },
      limits: defaults,
      price: { revision: 1, input: 0, cached: 0, output: 0 }
    },
    bindings: []
  })
  const session = agent.openSession('example')
  const run = session.submit('Hello', 'first')
  const status = await session.inspect(run)
  if (status.state !== 'completed') throw Error(status.state)
} finally {
  await runtime.close()
}
```

## 谁持有哪些端口

- 可信宿主持有 `createRuntime({ directory })` 返回值。SQLite 是持久选项，需指定独占的私有绝对目录，Unix 0700，Windows 由宿主设置专用 ACL。禁止与内核或执行环境共享。仅内存显式选 `memory: true`。单设备单写者，关闭后才能再次打开。应用标识、架构版本、修订、代次、指纹或事件尾不一致时拒绝。不得重建空库来跳过核查。
- `createAgent` 绑定宿主核实的主体、实例、定义、价格、模型和目录。网关 binding 必须随模型地址、路由或外发政策修订。`@omnioperator/rt-sdk` 只描述普通 AgentClient 和 SessionClient。宿主按最小权限交付单个会话，禁止将可信组装、Worker 创建、网关、数据库或管理令牌交给模型。
- `openSession` 创建或按 ID 接管。`submit(text,key)` 返回 runId，同键同输入幂等。`steer(runId,text,key)` 只在下一步生效。`getRun` 同步读取，`inspect` 请求核查并等到可观察边界。`pause` 等步骤结束，`resume` 唤醒，`cancel` 传播取消。`subscribe(listener,after,onError)` 返回退订函数。按 event.seq 保存游标，delta 为临时片段，不用来重建历史。
- `checkpoint` 保存经摘要校验的历史前缀。`clearSession` 要求全部结案，删除输入、回答、摘要、检查点及参数，保留无正文事件、计量、操作与回执投影。它不会清除宿主备份或内核审计。会话、实例、宿主分别支持 `close`。关闭时停止受理与定时器，在途模型未知计量保留。卸载宿主前应先取消或核销需要停止的操作，按既有 Kernel 手册处理未停止环境。
- 真实工具由可信端用 `@omnioperator/rt-adapters` 的 `bindKernel` 绑定已连接的 Client、grantId、K16 描述生成的固定请求及工作域。每个物理目标保持同一个租约所有者。V1 正式工具只接收空参数对象。测试端口仅用于验证。模型只看到授权子集，工具结果限于 RT08 投影。`waiting-approval` 时宿主按 operations 中的 ID 经内核独立复核并决定。`waiting-review` 不重试，先核对 byKey、效果和清理证据，按 P14 核销后再 inspect。
- `createWorker(hostConfig,workspace)` 只允许可信宿主使用。每个 Worker 单独创建身份、实例、绑定和工作域，`assign` 固定一次 RT14，输出由 `inspect/report` 读取。取消和关闭只作用于自身，禁止下级委派。重启按相同配置和相同执行契约重新挂接，保持同一操作键。宿主决定验收判据，运行时验证约定的文本或 JSON 格式。

## 数据与模型

模型源经 `gateway` 绑定外发回调，生产端需按内容分类拒绝机密信息。已知凭据模式做筛选，任意自然语言无法保证自动识别。不要把密钥放入消息、工具、系统提示或工作区。默认保存筛选后的本地会话。SQLite 未做应用层加密，需要主机磁盘保护。进程同权限代码是可信边界。

`chat` 使用固定 HTTPS 入口和请求时凭据函数，禁止跳转。纯 HTTP 只支持明确选择的 IPv4 回环测试模式且禁止凭据。`pnpm run runtime:live` 仅在可信终端显式启动，需本地配置替换后的 `OPENCODE_GO_API_KEY`，最多 4 个合成请求，每次最多 256 输出 Token。无凭据或 CI 标记输出 UNTESTED 并非零退出。命令不读取项目内容，不打印响应正文和凭据。独立联测走普通、流式、合成工具和结果反馈。生产密钥不得用于默认验证。

上下文窗口按保守字节估计含工具开销。`summarize: true` 开启计量摘要，默认只确定性裁剪。每笔请求按固定价格预留，已知用量按每百万 Token 的微货币单价向上取整。显式 429 才会有限重试。中断或未返用量按未知保留额度。模型、权限和资源以实际宿主约束为上限。大历史受会话投影 16 Mi 字符和 4096 笔输入上限约束，建议定期结案归档。

## 故障处理

关闭写者后备份整个私有目录。异常退出后由同一可信主体按原绑定重新打开，先复算检查点和后续有效历史，再协调未完成请求。未知计费不重发原决策。尚未派发的意图可推进，已发送的只查原始键。无法确认的操作留在核查状态，禁止通过清空记录、换键、换授权或重建工作区重放。恢复前须同时核对微内核和隔离环境证据。

## 真实联调与重启

执行 `pnpm run test:runtime-integration`。macOS 仅跑支持的原生子集。完整容器验证按[专用容器手册](../development/CONTAINER.md)设置受保护的 OMNI_CONTAINER_FIXTURE，未提供后端的显式联调会失败。真实切点只在专用 Linux 子进程临时目录触发。

K16 的请求参数 binding 随启动代次变化。可信宿主需将原描述、授权引用、含 binding 的原请求、原主体及工作域关联保存在其受控记录，重连同主体 Client 后为历史会话装配原请求。回执仅通过 byKey 和 get 读取。不要把新描述或重新签发的授权替换进原会话。新操作使用新启动的描述并重新授权。原绑定失效时拒绝派发。见 [ADR-055](../decisions/README.md) 与[真实切点](../../tests/runtime/integration-crash.test.ts)。
