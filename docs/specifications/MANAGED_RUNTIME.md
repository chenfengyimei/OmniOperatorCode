# Runtime 托管接口兼容性评审

N33 · 原 Worker 仅 assign、report、inspect、cancel、close。inspect 和打开会话会唤醒执行，不能用于恢复预检。保留原入口、九份声明锁、RT14 格式与旧数据库。在 rt-composition/managed-v1 创建单任务控制器。按原主体、配置、Assignment 和绑定验证已存记录，observe、inspectOperations 只返回快照。明确激活后复用 Runner。暂停、检查点、受控补充、关闭和清理各自独立。只在授权、效果和清理均有结论后允许替换。核查沿用 ADR-055 原键及历史绑定。

R29 通过专用子入口绑定 Go 会话标识。普通 chat 不继承提供商标识。测试隔离和历史签名。回退停新派发，按原键核销未决操作，再撤下新增入口，不移动历史快照。
