# EX 1.0.0 协议索引

跨边界调用使用 validate(编号小写, 数据, 版本)，未知编号或版本报 VERSION，闭合 Schema、P01 规范化失败报 INVALID，非法状态边报 CONFLICT。每次返回独立快照，缺少实际授权或有效证据时不得产生副作用。状态转换采用[转换表](../../../extensions/contracts/src/transitions.json)，[进程内端口](../../../extensions/contracts/src/ports.ts)单独锁定。兼容检查运行 `pnpm run check:extensions`。升级须添加版本和迁移用例，旧锁只读。

| 协议 | 数据 | 约束 |
| --- | --- | --- |
| [EX01](../../../extensions/contracts/src/schemas/1.0.0/ex01.json) | Manifest | 受信内容及权限要求 |
| [EX02](../../../extensions/contracts/src/schemas/1.0.0/ex02.json) | Dependency | 精确依赖，拒绝缺项和环 |
| [EX03](../../../extensions/contracts/src/schemas/1.0.0/ex03.json) | Contribution | 贡献唯一性与版本 |
| [EX04](../../../extensions/contracts/src/schemas/1.0.0/ex04.json) | Lifecycle | 排空、卸载与代次 |
| [EX05](../../../extensions/contracts/src/schemas/1.0.0/ex05.json) | ToolBinding | 模型工具到已登记能力的映射 |
| [EX06](../../../extensions/contracts/src/schemas/1.0.0/ex06.json) | Skill | 延迟加载与资源范围 |
| [EX07](../../../extensions/contracts/src/schemas/1.0.0/ex07.json) | McpService | 服务代次与工具限制 |
| [EX08](../../../extensions/contracts/src/schemas/1.0.0/ex08.json) | ExtensionPolicy | 宿主决定的信任范围 |
