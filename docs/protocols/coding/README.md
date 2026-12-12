# CP 1.0.0 协议索引

跨边界调用使用 validate(编号小写, 数据, 版本)，未知编号或版本报 VERSION，闭合 Schema、P01 规范化失败报 INVALID，非法状态边报 CONFLICT。每次返回独立快照，缺少实际授权或有效证据时不得产生副作用。状态转换采用[转换表](../../../coding/contracts/src/transitions.json)，[进程内端口](../../../coding/contracts/src/ports.ts)单独锁定。兼容检查运行 `pnpm run check:coding`。升级须添加版本和迁移用例，旧锁只读。

| 协议 | 数据 | 约束 |
| --- | --- | --- |
| [CP01](../../../coding/contracts/src/schemas/1.0.0/cp01.json) | EngineeringError | 关联错误 |
| [CP02](../../../coding/contracts/src/schemas/1.0.0/cp02.json) | Repository | 仓库身份与版本 |
| [CP03](../../../coding/contracts/src/schemas/1.0.0/cp03.json) | Workspace | 工作区唯一归属 |
| [CP04](../../../coding/contracts/src/schemas/1.0.0/cp04.json) | Environment | 不可变开发环境 |
| [CP05](../../../coding/contracts/src/schemas/1.0.0/cp05.json) | RepositoryMap | 派生仓库视图 |
| [CP06](../../../coding/contracts/src/schemas/1.0.0/cp06.json) | Instructions | 规范来源与作用域 |
| [CP07](../../../coding/contracts/src/schemas/1.0.0/cp07.json) | FileObservation | 修改前复核观察 |
| [CP08](../../../coding/contracts/src/schemas/1.0.0/cp08.json) | FileOp | 相对路径操作 |
| [CP09](../../../coding/contracts/src/schemas/1.0.0/cp09.json) | Search | 分页结果绑定工作区 |
| [CP10](../../../coding/contracts/src/schemas/1.0.0/cp10.json) | Edit | 唯一原文与版本检查 |
| [CP11](../../../coding/contracts/src/schemas/1.0.0/cp11.json) | Patch | 整批编辑预检 |
| [CP12](../../../coding/contracts/src/schemas/1.0.0/cp12.json) | Command | 受控程序及执行环境 |
| [CP13](../../../coding/contracts/src/schemas/1.0.0/cp13.json) | Job | 后台作业归属与状态 |
| [CP14](../../../coding/contracts/src/schemas/1.0.0/cp14.json) | PackagePlan | 受信依赖源和脚本策略 |
| [CP15](../../../coding/contracts/src/schemas/1.0.0/cp15.json) | LanguageProfile | 语言匹配和工具链 |
| [CP16](../../../coding/contracts/src/schemas/1.0.0/cp16.json) | SymbolLocation | 语义位置和版本 |
| [CP17](../../../coding/contracts/src/schemas/1.0.0/cp17.json) | GitRef | 精确引用变化 |
| [CP18](../../../coding/contracts/src/schemas/1.0.0/cp18.json) | ChangeSet | 候选来源与内容 |
| [CP19](../../../coding/contracts/src/schemas/1.0.0/cp19.json) | Integration | 集成及发布目标 |
| [CP20](../../../coding/contracts/src/schemas/1.0.0/cp20.json) | TestSuite | 测试发现和可信命令 |
| [CP21](../../../coding/contracts/src/schemas/1.0.0/cp21.json) | TestPlan | 最小充分选测 |
| [CP22](../../../coding/contracts/src/schemas/1.0.0/cp22.json) | TestEvidence | 结果、有效期及独立身份 |
| [CP23](../../../coding/contracts/src/schemas/1.0.0/cp23.json) | ReviewFinding | 审查问题及解决状态 |
| [CP24](../../../coding/contracts/src/schemas/1.0.0/cp24.json) | Delivery | 分开记录验收、合入与发布 |
