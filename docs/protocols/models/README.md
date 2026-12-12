# MD 1.0.0 协议索引

跨边界调用使用 validate(编号小写, 数据, 版本)，未知编号或版本报 VERSION，闭合 Schema、P01 规范化失败报 INVALID，非法状态边报 CONFLICT。每次返回独立快照，缺少实际授权或有效证据时不得产生副作用。状态转换采用[转换表](../../../models/contracts/src/transitions.json)，[进程内端口](../../../models/contracts/src/ports.ts)单独锁定。兼容检查运行 `pnpm run check:models`。升级须添加版本和迁移用例，旧锁只读。

| 协议 | 数据 | 约束 |
| --- | --- | --- |
| [MD01](../../../models/contracts/src/schemas/1.0.0/md01.json) | ModelError | 错误关联与计费不确定性 |
| [MD02](../../../models/contracts/src/schemas/1.0.0/md02.json) | Provider | 受信地址与凭证引用 |
| [MD03](../../../models/contracts/src/schemas/1.0.0/md03.json) | ModelDescriptor | 模型能力与实际核验 |
| [MD04](../../../models/contracts/src/schemas/1.0.0/md04.json) | ModelProfile | 角色路由边界 |
| [MD05](../../../models/contracts/src/schemas/1.0.0/md05.json) | Content | 消息及工具配对 |
| [MD06](../../../models/contracts/src/schemas/1.0.0/md06.json) | InferenceRequest | 模型请求及截止 |
| [MD07](../../../models/contracts/src/schemas/1.0.0/md07.json) | InferenceResponse | 正式决策与终止 |
| [MD08](../../../models/contracts/src/schemas/1.0.0/md08.json) | StreamEvent | 有序增量和终止 |
| [MD09](../../../models/contracts/src/schemas/1.0.0/md09.json) | Usage | 观测值，缺量按未知处理 |
| [MD10](../../../models/contracts/src/schemas/1.0.0/md10.json) | Price | 每百万 Token 微货币单价 |
| [MD11](../../../models/contracts/src/schemas/1.0.0/md11.json) | Route | 固定绑定与选择依据 |
| [MD12](../../../models/contracts/src/schemas/1.0.0/md12.json) | ModelPolicy | 外发有效期和费用上限 |
