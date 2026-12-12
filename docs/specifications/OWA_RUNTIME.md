# OWA / ARCS 开发运行手册

环境采用 Node.js 24.16.0 和 pnpm 11.25.0。按 [工程规范](../development/ENGINEERING.md) 冻结安装。开发验证按下列顺序进行。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run arcs:smoke
pnpm run owa:smoke
pnpm run test:owa
pnpm run verify
```

[公开接口清单](OWA_API.md)按调用者列出能力边界。[最小装配示例](../../scripts/owa-lab.mjs) 中的 scenario 使用一份合成词条验证器和两个互斥的工作区。只读 [SDK](../../owa/sdk/src/index.ts) 与 [可信装配](../../owa/composition/src/index.ts) 分开交付。ARCS 只需 [独立端口](../../arcs/sdk/src/index.ts) 和项目存储，[独立驱动](../../scripts/arcs-smoke.mjs) 限制实际加载图。OWA 的普通客户端已经绑定项目所有者。上层只能把连接交给已经过宿主认证的用户。其他参与者通过绑定其身份的协作端口参与，不向模型交付绑定器。

## 建立项目和任务

1. 宿主持有每项目唯一的 `runtimeAdapter`。为每次分配独立生成 HostConfig，Main 不含工具。真实工具通过 `bindKernel` 绑定正式 SDK 客户和已获批准的登记能力。工作区绑定和操作键属于原身份，禁止借用当前会话替代。
2. 使用 `createOwaHost().openProject(options)`，指定 projectId、owner、私有绝对目录、预算、单次上限、档案、授权函数、独立验证器及运行时。省略目录时仅用于内存测试。持久运行把 Runtime 放在同项目的独立 runtime 子目录。其他系统自行管理各自数据库。
3. 等待 `ready` 完成只读协调。用 `connect()` 获取连接，通过 `openMainSession().submit` 提交带 kind 的目标、咨询、查询或提示。也可先 createGoal，经宿主 plan 或 commitPlan 提交候选图。模型只输出局部任务。可信宿主负责把新增需求绑定到正确修订。修改后的目标需重新规划。相同主体和请求键只绑定一份内容。已结算的业务事实留在所属系统。
4. 使用 listTasks、explainTask、inspect、getReport 和 subscribe 读取状态。订阅从已成功消费的最后序号继续，断线重新连接。客户端 close 仅断开连接，宿主 close 关闭受理并排空。默认自动调度。测试可禁用自动推进并显式调用 tick。
5. 验证器按已批准的工作区、输入和契约检查可验证内容，返回必要字段、可见范围和有效期。验收前复核 SHA-256、来源和独立身份。真实工具必须核对操作键、结果摘要及隔离停止证明。验证器失败只挂起对应工作。已验证且目标完成后才用 summarize 请求 Main 汇总。

## 协商、介入和恢复

关系由授权宿主登记。每个主体绑定 owner。提案绑定基础摘要和影响范围。兼容性依据受支持的对象 Schema、枚举、事件和生命周期方向判断。未知或破坏性变更逐主体明确同意后还需所有者批准。变更范围变化须新提案。业务侧必须保留旧版本和未决义务。协作组验收使用宿主注入的独立集成验证器，缺失时不能通过。

介入按 OW18 逐步流转。接管先冻结并保存检查点，再向宿主获取旧授权撤销、真实停止、效果核销、工作区释放和新授权的同代证明。没有完整证明时保留占用。检查结果为 review 时，仅通过原绑定和原键核查微内核。未核销前禁止手工删除数据库、另建任务或授予新写者规避占用。撤权不能撤回已经外发的内容。

意外退出后，先恢复 Sandbox 与 Kernel，再以相同配置重建受信适配器。使用同目录和原项目标识打开项目。数据库校验失败时停止自动恢复并保全原目录。在可信隔离副本中复核事件尾、检查点、原始回执和未核销预算。跨库请求未返回时只能核查原键。暂停、审批、等待核查和工作区占用分别计算。未知用量保留预留。

## 专项验证

Linux 专用环境按[容器手册](../development/CONTAINER.md)建立测试镜像和清单。仅在该环境运行 `pnpm run test:owa-integration`。缺少环境返回非零。普通回归只运行当前平台可用的用例。

`pnpm run owa:live` 仅限显式本地联测。凭证由 OPENCODE_GO_API_KEY 注入。OMNI_LAB_COST_MICROS 为正数且最多 32000。合成驱动使用每百万 Token 1000000 微单位的固定开发计量价，单次 4000 Token 预留，总上限 32000，最多八次，单次输出不超过 2048。该计量用于约束本次实验，不代表供应商账单。模型无法配置请求头。会话标识参照 [Go 客户端要求](https://opencode.ai/docs/console/go/#where-can-i-use-it)。不输出模型正文和凭证。

## 可信运维扩展评审

N64 复核发现普通 SDK 没有理由读取项目待投递队列或登记知识，而宿主必须能在重启后核对它们。按 ADR-057、070、073 增加仅对可信装配和测试开放的 `@omnioperator/owa-composition/control-v1`。以实际项目宿主句柄查找绑定，拒绝普通连接和关闭后的引用。它提供受限的协商通知、人工决策、可见知识及介入记录。数据库、任意读取、原始密钥和执行授权均不进入接口。既有 OW、AR、RT 及 N62 公开声明不动。新增记录沿用私有工作单元，不更改旧行，回退时先核对未确认通知再撤下扩展。
