# 基础协议实现与契约复用

N03 · 协议集 1.0.0 · [验收记录](../acceptance/N03.md) · [变更规则](GOVERNANCE.md)

## 权威来源与范围

- [20 份规格](README.md) 解释行为和信任前提。每份规格的字段表保留设计上下文，当前可传输结构以本页索引的 JSON Schema 2020-12 为准。规格和实现发生冲突时暂停该版本发布，修正后再复核。
- 每个文件的 `$id` 是固定版本的离线标识。根 `anyOf` 列出本协议记录。`$defs` 的命名定义跨协议唯一，局部或相对 `$ref` 必须能在这组文件内解析。名称与记录路由从这组定义生成。生成器不解析网络或任意路径。相同形状可能出现在不同语境，接收端必须指定预期协议和种类。
- [生成物](../../protocols/src/generated.ts) 包含 69 项命名定义、记录映射、配置默认值和 10 张状态表。状态边来自规格中的状态表，转移函数只判断起止边合法性。审批、事务、权限与时限条件仍需在对应动作处重验。
- [进程内端口](../../protocols/src/ports.ts) 约定受信调用。公开类型不能证明输入来自可信来源。绑定、租约和后端证明通过结构校验后仍是数据，不会生成 Admin、Handle、Permit、Tx 或 Environment。实际实现必须检查引用身份、作用域、代次与有效性。
- [跨字段校验](../../protocols/src/semantics.ts) 处理规范字节限制、指纹、操作关联、快照与回执一致性。[行为判据](../../protocols/src/policies.ts) 只对传入的已验证事实计算结果，不保存授权、不分配租约、不调用后端。需要完整证据集合的函数由可信使用方传入全部记录。

## 数据和测试索引

中列链接指向权威 Schema。每个记录都参与 [通用套件](../../tests/contracts/records.test.ts)。末列是专项用例入口，相关跨协议断言也分布于 [故障试验](../../testing/src/recovery.ts) 和 [后端契约](../../testing/src/backend-contracts.ts)。

| 规格 | Schema 中的记录 | 专项断言 |
| --- | --- | --- |
| [P01](P01.md) | [Frame](../../protocols/src/schemas/1.0.0/p01.json) | [编码与帧 · 原始字节、规范排序和 F01–F03](../../tests/contracts/encoding.test.ts) |
| [P02](P02.md) | [Fault](../../protocols/src/schemas/1.0.0/p02.json) | [可信错误投影，UNKNOWN 与 BUSY](../../tests/contracts/authorization.test.ts) |
| [P03](P03.md) | [Subject、Binding](../../protocols/src/schemas/1.0.0/p03.json) | [句柄按引用匹配、代次推进、重启及到期](../../tests/contracts/authorization.test.ts) |
| [P04](P04.md) | [Grant、Approval](../../protocols/src/schemas/1.0.0/p04.json) | [单条授权、拒绝自批、指纹、防重复消费和撤权先后](../../tests/contracts/authorization.test.ts) |
| [P05](P05.md) | [Health、CloseReport](../../protocols/src/schemas/1.0.0/p05.json) | [逆序、清理暂停、并发等待与失败重试](../../tests/contracts/services.test.ts) |
| [P06](P06.md) | [CapabilityRef、Declaration、Capability](../../protocols/src/schemas/1.0.0/p06.json) | [版本数值顺序、整批拒绝、重装代次与计数能力](../../tests/contracts/services.test.ts) |
| [P07](P07.md) | [Request、Operation、Receipt、View](../../protocols/src/schemas/1.0.0/p07.json) | [有效参数去重、指纹、回执与核查状态分离](../../tests/contracts/authorization.test.ts) |
| [P08](P08.md) | [Event](../../protocols/src/schemas/1.0.0/p08.json) | [提交后排序、撤权清队列与慢订阅 gap](../../tests/contracts/services.test.ts) |
| [P09](P09.md) | [Message、Delivery、Ack](../../protocols/src/schemas/1.0.0/p09.json) | [收件去重、篡改拒绝、确认丢失和到界 STALE](../../tests/contracts/services.test.ts) |
| [P10](P10.md) | [Task](../../protocols/src/schemas/1.0.0/p10.json) | [任务取消、核查优先级、三次预算和终态](../../tests/contracts/authorization.test.ts) |
| [P11](P11.md) | [RecordKey、Snapshot](../../protocols/src/schemas/1.0.0/p11.json) | [所有者权限、版本竞争、旧副本和墓碑](../../tests/contracts/recovery.test.ts) |
| [P12](P12.md) | [StoreInfo](../../protocols/src/schemas/1.0.0/p12.json) | [同事务回滚、一致读取、分页和句柄过期](../../tests/contracts/recovery.test.ts) |
| [P13](P13.md) | [Lease](../../protocols/src/schemas/1.0.0/p13.json) | [目标占用、停止证据、独立效果证据与迟到的 fence](../../tests/contracts/backend.test.ts) |
| [P14](P14.md) | [Checkpoint、Review、Evidence、Decision、RecoveryReport](../../protocols/src/schemas/1.0.0/p14.json) | [两轮恢复、核查归属和被省略的冲突证据](../../tests/contracts/recovery.test.ts) |
| [P15](P15.md) | [Probe、Attestation、Dispatch、Outcome、StopProof](../../protocols/src/schemas/1.0.0/p15.json) | [仅 mock、一次性许可、取消、矛盾回执和停止证明](../../tests/contracts/backend.test.ts) |
| [P16](P16.md) | [Dependency、Manifest、PluginView](../../protocols/src/schemas/1.0.0/p16.json) | [白名单工厂、摘要、排空、初始化回滚与旧引用失效](../../tests/contracts/services.test.ts) |
| [P17](P17.md) | [Settings、ConfigSnapshot](../../protocols/src/schemas/1.0.0/p17.json) | [分层取值、严格键集、来源、摘要、原投递预算](../../tests/contracts/services.test.ts) |
| [P18](P18.md) | [Diagnostic、Sample](../../protocols/src/schemas/1.0.0/p18.json) | [指标名、诊断字段、丢弃计数、容量与输出失败](../../tests/contracts/services.test.ts) |
| [P19](P19.md) | [Audit、Cursor、AuditPage](../../protocols/src/schemas/1.0.0/p19.json) | [审计页上界、顺序、敏感字段与 B/C 回滚](../../tests/contracts/services.test.ts) |
| [P20](P20.md) | [PlatformInfo](../../protocols/src/schemas/1.0.0/p20.json) | [墙钟、单调时钟、回拨、唤醒、路径段词法拒绝](../../tests/contracts/services.test.ts) |

## 读写边界

P01 的 Frame 是公共外层。其余 19 份协议共 44 种记录能作为 body。kind 是记录名全小写，例如 CapabilityRef 对应 `capabilityref`。不支持套一层 `p01.frame` 来转发任意记录。P01 中的 Object 在 TypeScript 里命名为 JsonObject，以免与内置 Object 混淆。

```mermaid
sequenceDiagram
    participant A as 边界适配器
    participant B as P01 解码器
    participant C as 本地 Schema 和语义判据
    participant D as 未来可信调用端
    A->>B: 原始字节、预期协议、预期种类
    B->>B: 限长、UTF-8、键与原始数值、深度
    B->>C: 校验 Frame，再核对精确版本与路由
    C->>C: 检查指定记录和跨字段条件
    alt 输入不合格
      C-->>A: 受限 Fault
    else 记录合法
      C-->>A: 已解码数据
      A->>D: 数据及另外持有的进程内引用
      D->>D: 独立核验身份、权限和执行前提
    end
```

在仓库运行 `pnpm run build` 后，可用 ESM 消费工作区包。

```ts
import { decode, encode, type Request } from '@omnioperator/protocols'

const request: Request = {
  key: 'k1',
  capability: { name: 'test.count', version: '1.0.0', generation: 1 },
  targetId: 'counter1',
  args: { label: 'ok', delta: 1 },
  isolation: 'mock',
  timeoutMs: 1000,
}
const bytes = encode({
  protocol: 'p07', version: '1.0.0', traceId: 'tr1', kind: 'request', body: request,
})
if (bytes.ok) {
  const incoming = decode(bytes.value, 'p07', 'request')
  if (incoming.ok) {
    const target: string = incoming.value.body.targetId
    // target 只是请求中的数据，仍需可信端核对授权。
    void target
  }
}
```

`validate('Request', input)` 用于独立内存数据，返回脱离原对象的副本。`validate('Frame', input)` 还会检查版本和已知 body。已解析对象丢失了原始键与数字信息，外部字节必须经 `decode`。`encode` 对内存对象也执行类型、字节与层级限制，不调用访问器和自定义 toJSON。错误以 `{ok:false,error}` 返回，未绑定可信上下文时使用固定 traceId `protocol`。异步端口使用 `Promise<Result<T>>`。只有受权的调用方可以投影敏感关联标识。

`canonicalize` 返回 UTF-8 规范字节，`digest` 计算域隔离 SHA-256，`fingerprint` 使用 P07 的有效参数顺序。JSON 数值的精度、条件字段、时间与代次不能单靠 TS 类型证明。受信方还须检查能力专有输入输出 Schema、配置上限和实际副作用。模拟后端只接受测试计数参数。P20 的 `pathSegments` 只检查词法条件，不能证明路径所有权、链接安全或真实隔离。

## 生成、变更和复验

1. 先按 [治理规范](GOVERNANCE.md) 说明受影响的定义、消费方、状态和双向迁移。编辑版本目录的 Schema、进程内端口或对应行为规格。禁止手改生成物。
2. 运行 `pnpm run generate`。它对传入生成器的引用使用已经校验过的命名类型，保留递归引用。条件必填、字节上限、有限整数、容器长度和关联约束由运行时检查。再运行 `pnpm run check:protocols`，只读比对生成内容，检查冻结的 [初始结构指纹](../../protocols/baselines/1.0.0.lock.json)。
3. [兼容检查](../../scripts/check-compatibility.mjs) 按定义、路由、状态边、端口与包入口报告变化。忽略说明类注解，其他结构变化保守地要求复核。端口与入口按源文本锁定，纯格式变更也可能触发。示例分别检查旧输入被新约束收紧、新输出因新增字段被旧消费者拒绝。无已发布旧版本，尚无真实对端迁移结论。
4. [防回归测试](../../tests/contracts/evolution.test.ts) 在临时副本里实际改写生成物、外部引用、字段上界、状态边和接口名。普通生成不会改写基线。`--initialize` 只允许创建尚不存在的首份锁文件，不能覆盖旧文件。变更已确认版本时保留旧 Schema、旧样本与旧解释器，评审新版本并补新旧双方消费用例，不能删除旧锁来消除失败。
5. 运行 `pnpm run test:contracts` 和 `pnpm run verify`。交付快照另按 [工程规范](../development/ENGINEERING.md) 做干净安装复验。

## 给 N04 的复用入口

[测试支持包](../../testing/src/index.ts) 与协议包分离。用 `fixtures()` 取得独立样例。每个契约提供 name 和 run，通过测试适配器注入实现，不能由运行时引用测试包。

| 入口 | 注入方式 | 仍需真实实现证明的条件 |
| --- | --- | --- |
| [codecContracts](../../testing/src/contracts.ts) | 注入编码、解码和校验函数，见记录测试 | SDK 边界上的可信调用方绑定和授权顺序 |
| [storeContracts](../../testing/src/store-contracts.ts) | 每例提供空存储、绑定写入端口和记录键 | SQLite 独占、跨进程竞争、持久投递及掉电恢复 |
| [backendContracts](../../testing/src/backend-contracts.ts) | 提供模拟级 Backend、固定 Dispatch 和受信的许可工厂 | 真正的 B 提交后才能发证，清理与迟到回执由内核复核 |
| [recoveryContracts](../../testing/src/recovery.ts) | 注入按切点执行并返回计数与观测结果的驱动 | 用独立子进程、真实存储、外部计数器替换内存脚本，连续重启两次 |

专项测试还直接驱动单个场景的测试替身。它们只模拟有限的主体、记录、消息、插件和故障时序。N04 需保留这些断言，并把驱动接到真实模块上。替身没有运行第三方代码、操作系统命令、网络或真实隔离的能力。
