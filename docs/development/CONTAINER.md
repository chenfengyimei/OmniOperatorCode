# Linux 本地容器候选运行手册

仅限独立可信宿主和专用测试机。Docker 引擎访问权属于宿主管理权限，不能交给 SDK 调用方。推荐单独 Linux 虚拟机，关闭宿主目录共享、端口自动转发及 SSH 代理转发。无需在日常开发机上开启 Docker 远程服务。本项目只连接本地 Unix 套接字，容器内没有控制套接字。

## 复现

在 Linux 测试机准备锁定的 Node 24.16.0、pnpm 11.25.0、系统 tar、ldd、Docker CLI 和本机 Linux Docker 引擎。使用受信非 root 测试用户和已授予的引擎访问权限。先核对 Node 发布校验和和引擎版本。构建只使用本地受信 Node 可执行文件和系统动态库，禁止替换为待测项目自带程序。

```sh
pnpm install --frozen-lockfile --ignore-scripts
state=$(mktemp -d)
node scripts/build-isolation-image.mjs > "$state/image.json"
export OMNI_CONTAINER_FIXTURE="$state/image.json"
pnpm run test:isolation
```

重用同一份受保护的清单和不可变镜像 ID 进行复验。执行后核对 `docker ps -a --filter label=omni.attempt` 与测试前清单。若有未决记录先按恢复流程处置。只清理由本次测试创建且已确认归属的镜像和目录。普通跨平台回归在未提供本机候选时会列出跳过的真实用例。Linux 上显式运行 `test:isolation` 缺少清单即失败。

## 限定范围

- `openContainer` 仅供可信宿主注入。传入独占的 0700 暂存目录，内含登记的普通单链接输入文件和独立 `out` 目录。宿主负责建立私有副本并阻止其他进程并发替换，不得直接挂载用户仓库、数据库、凭证目录、设备或宿主家目录。输入最多 128 个，单个 16 MiB，合计 32 MiB。将返回的输入摘要绑定至策略来源。禁止运行时从网络拉取镜像。
- 仅支持 `node` 运行已登记的 .mjs 文件及 `check` 静态语法检查，工作目录固定，程序参数在脚本名之后。白名单仅提供固定 CI、TZ、LANG 值。只读根、独立 PID 命名空间、禁提权、清空 capabilities、[禁止直接联网](https://docs.docker.com/engine/network/drivers/none/)和[显式容器约束](https://docs.docker.com/reference/cli/docker/container/run/)。只允许向指定输出目录写入。输出始终按不可信数据处理，不直接回写原仓库。
- `ProcessSupervisor` 只接受私有绑定句柄，先阻止新启动再取消。结束报告和停止证据分别核对。拒绝用 Docker 客户端断开作为已停止事实。通过完整容器 ID 与本次标签检查退出、移除及清单无残留。状态未知时保留占用。N14 前不要把进程内记录用于崩溃恢复。
