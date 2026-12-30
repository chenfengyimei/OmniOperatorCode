# 安装与第一次运行

## 选择安装方式

普通用户优先使用桌面安装包。开发者或需要修改 OmniOperatorCode 源码时使用源码方式。

### 桌面版本

从 [GitHub Release v1.0.1](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.1) 下载对应工件。下载后先核对 `SHA256SUMS.txt`，再运行安装程序。

| 平台 | 工件 |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.1-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.1-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.1-linux-x64.AppImage` |

当前版本的清单签名用于工件完整性校验。它还没有 Apple 公证、Windows Authenticode 或发行级 Linux 签名。共享电脑或生产环境请等待对应平台的正式签名版本。

### Windows

双击安装器并按向导选择当前用户安装或自定义目录。安装完成后会创建开始菜单和桌面快捷方式。以后从快捷方式、开始菜单或「已安装的应用」启动和卸载，不需要再次打开安装器。

在 `optimize` 分支的 Windows x64 测试包中，首次打开时应用会在后台准备随包的 Node、系统 PowerShell 和独立的 AppContainer。可以直接在默认工作区输入需求。连接好默认模型后，使用 Super 发送消息即可。普通的 JavaScript、TypeScript 开发无需另装 Bash、WSL2 或 Docker。

重新启动时，应用会检查自动安装的 Node 和 TypeScript 编译器。如果文件缺失或与随包版本不一致，应用会在新的私有目录中重新准备，并保留旧目录和项目文件。检查期间无需重复发送消息。手动选择的环境保持原样。

如果项目需要 Linux 命令，打开「设置 → 构建环境」，选择「WSL2 · Bash」，在系统窗口选择已配对的专用环境目录并确认。装有普通 WSL 发行版的电脑仍需准备专用环境。选择「PowerShell · 内置」可切回 Windows。切换前先让在途任务结束。这个选择适用于当前用户的所有项目，重启后也会保留。已经发布的旧安装包以对应版本的说明为准。

### macOS

打开 DMG，把 OmniOperatorCode 拖到「应用程序」。复制完成后从启动台、聚焦或访达启动。DMG 可以推出并删除，应用和工作区不会因此丢失。

Apple 芯片上的开发 Worker 在专用虚拟机内使用 Linux Bash。终端里能找到的命令取决于客机镜像。需要 Xcode 或 macOS 原生工具的项目不能用这条链路验证。

### Linux

把 AppImage 放在希望保留的位置，赋予执行权限后启动。卸载时删除 AppImage。系统需要支持 AppImage 和 Chromium 运行所需的图形环境。

### 默认工作区

首次启动会自动创建并授信一个默认工作区，通常位于用户主目录下的 `OmniOperatorCode Workspace`。应用不会要求用户先选择目录，也不会删除这个默认工作区。之后可以从「打开项目」添加其他目录，新增目录会经过系统文件选择器和明确授信。

桌面应用使用隐藏的 GUI 网关进程，不应该出现持续打开的终端窗口。关闭窗口不会取消已经受理的任务。从托盘或菜单选择「退出」才会关闭应用外壳和它拥有的网关连接。

## 源码启动

源码开发需要 Git、Node.js 24.16.0 和 pnpm 11.25.0。版本以 [.node-version](../../.node-version) 和根 `package.json` 为准。

```sh
git clone https://github.com/chenfengyimei/OmniOperatorCode.git
cd OmniOperatorCode
pnpm install --frozen-lockfile --ignore-scripts
mkdir ../omni-demo
pnpm start --project ../omni-demo
```

源码启动会构建必要的工作台文件并打开本机工作台。仓库根目录直接运行 `pnpm start` 会把仓库作为当前项目。开发者也可以使用 `pnpm run desktop` 打开桌面窗口，或使用 `pnpm run cli` 进行终端会话。

源码模式的启动终端用于诊断和显式关闭网关。桌面安装包不要求用户保留终端。源码模式需要停止网关时，在原启动终端输入 `stop`。

## 连接模型

1. 打开左下角设置或输入区的「连接模型」。
2. 选择供应商，填写模型 ID、端点和凭据。DeepSeek 等远端供应商可能产生费用。Ollama、LM Studio 和 vLLM 等本机服务需要先自行启动。
3. 保存后回到会话。模型可在会话级选择推理强度和上下文档位。
4. 没有可用工程隔离环境时先使用 Chat。Work 和 Super 的工程写入会在缺少必需能力时停止，不会偷偷回退到无约束宿主。

## 第一个任务

新会话默认是 Super。可以先发送以下需求。

> 创建一个自包含的个人主页，标题是春日书架，列出三本书，并说明要修改或新建哪些文件。

发送前核对模型、权限和文件范围。默认审批模式下选择「允许并保存」后，本机服务会检查候选、执行固定检查并写入项目。结果回复会说明实际保存的文件和检查结果。

要核对具体命令，在 Main 回复下打开「查看 Worker 会话」，展开工具列表中的「运行终端命令」。可以查看命令及退出码。手动选择文件时，可为这次范围开启终端权限。命令作用于独立的离线副本，项目文件由编辑工具和保存流程写回。详见[工具清单和终端使用示例](../specifications/AGENT_TOOLS.md)。

## 退出与卸载

退出应用不会删除项目或个人档案。卸载只移除应用本体，默认工作区和项目文件仍然保留。共享电脑建议先在设置中清除离线缓存，再按操作系统的标准卸载流程处理。
