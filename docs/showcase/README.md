# CodePulse 长程项目演示

[返回项目首页](../../README.md) · [English](../../README.en.md) · [工作台用户指南](../wiki/User-Guide.md)

这组截图记录了一次从空目录开始的长期复杂开发任务。用户先给 Super 一个目标，再补充需求和代码反馈。OmniOperatorCode 让 Main 拆分前端、后端和可视化三个模块，复用 Worker 继续迭代，处理失败的检查，接收代码反馈，最后交付一个可以运行的 **CodePulse** 依赖分析工具。

CodePulse 是这次演示中由 OmniOperatorCode 写入临时项目的成品，包含前端页面、Node.js 后端、SVG 可视化和自动化测试。最终页面扫描 OmniOperatorCode 的 81 个包和 240 条依赖关系，并提供全景依赖图与按包计算的影响路径。

## 演示边界

- 工作台、会话、派工、Worker 续接、工具记录和文件写回使用 OmniOperatorCode 的实现。
- 演示使用本地回环模型脚本按预设步骤返回消息和补丁，隔离执行器使用测试装配。没有连接付费模型、真实第三方账号或生产隔离环境。
- CodePulse 的文件确实在独立临时目录中创建、修改并运行测试。截图用于展示完整交互和产物形态，不能替代真实供应商、真实隔离环境和三平台联验。
- 截图中的项目路径、会话 ID 和时间是一次运行的本地数据，分享时不包含密钥或用户项目。

## 1. 从空目录开始派工

用户的第一条消息是

> 从空目录开发 CodePulse，做一个能读懂大型代码仓库的依赖地图。前端做模块导航和详情，后端用 Node.js 扫描本地包清单，可视化用 SVG 画可交互的依赖图。不依赖外部服务，补上自动化测试。

Main 把同一个目标分成 `frontend`、`backend` 和 `visualization` 三个 Worker。每个 Worker 有自己的可继续会话和文件范围，Main 仍然负责统一协调、保存和向用户总结。

![Main 将一个空目录项目拆给 frontend、backend 和 visualization 三个 Worker](images/latest/codepulse-dispatch.png)

## 2. 并行实现多个模块

前端 Worker 负责模块树、搜索、详情和视图切换。后端 Worker 负责读取本地 `package.json`、去重依赖边并提供 HTTP 接口。可视化 Worker 负责 SVG 依赖图、目录分区和节点交互。探索阶段还启动了临时 Subagent，分别检查入口、依赖边界和环引用风险。

![三个 Worker 并排编辑 backend、frontend 和 visualization 文件](images/latest/codepulse-workers.png)

第一轮保存的产物包括

| 模块 | 交付内容 |
| --- | --- |
| `frontend` | `index.html`、`app.js`、`theme.css`，包含模块导航、搜索和全景／聚焦视图 |
| `backend` | `server.js`、`scan.js`、`server.test.cjs`，提供本地扫描和依赖图接口 |
| `visualization` | `chart.js`、`chart.test.cjs`，绘制带目录分区的 SVG 依赖图 |

其中一个可视化 Worker 的初始读取步骤失败，Main 保留已完成部分，让原 Worker 继续执行。这个过程展示了分批写回和失败模块续接，而不是因为一个模块短暂失败就丢弃整个项目。

## 3. 同一会话继续做影响分析

用户随后继续发送

> 继续做 CodePulse 的影响分析。复用原来的前端、后端和可视化 Worker。后端计算反向依赖的最短路径，前端列出直接和间接受影响的包，图上按层展开引用链。循环引用不能死循环，共享下游只算一次。保留原来的全景和聚焦视图，补测试。

Main 复用了原来的 Worker ID，并把新工作分发回原模块。后端增加反向依赖和最短路径计算，前端增加影响分析入口，可视化按层绘制引用链。共享下游只保留一条最短路径，循环引用使用访问记录避免重复遍历。

## 4. 在成品上做代码反馈

用户在差异界面给 `frontend/app.js` 的两处代码添加批量反馈。反馈保留文件、行号和原 Worker 身份，再由 Main 发回原来的前端 Worker。它可以直接使用上一轮已经读过的上下文继续修改，不需要重新寻找负责人。

![两条批量代码反馈和原 Worker 的文件范围](images/latest/codepulse-feedback.png)

## 5. 检查失败后继续修复

续改阶段第一次运行前端测试时返回退出码 1。Worker 重新读取文件，修复刷新恢复和无效链接回退，然后重新执行同一组测试并以退出码 0 结束。后端和可视化测试也在独立模块中通过。

![Worker 工具轨迹显示一次失败测试、再次运行和最终通过](images/latest/codepulse-tests.png)

这次演示的最终合并测试结果如下

```text
node --test backend/server.test.cjs backend/scan.test.cjs \
  frontend/app.test.cjs visualization/chart.test.cjs

tests 13
pass 13
fail 0
```

## 6. Main 汇总交付

Main 在同一会话中汇总三个 Worker 的回报、修改文件、测试状态和下一轮接续关系。用户可以从回复打开网页预览、查看 Worker 会话，或继续发送新的跨模块需求。

![同一 Super 会话汇总三名 Worker 的文件写回和检查结果](images/latest/codepulse-final.png)

## 7. 由 Agent 产出的 CodePulse 成品

成品页面扫描了 OmniOperatorCode 的包清单。左侧可以按目录浏览模块，中心用 SVG 展示全景依赖图，右侧显示当前包的直接依赖和引用者。

![CodePulse 成品的 81 包全景依赖地图](images/latest/codepulse-dependency-map.png)

选择 `contracts` 后，CodePulse 会把直接引用和间接引用按层展开。图中的每条路径都来自后端计算结果，循环和共享下游已经在测试中覆盖。

![CodePulse 成品的 contracts 影响路径图](images/latest/codepulse-impact-map.png)

## 如何在本机验证这些操作

上面的七张 CodePulse 截图来自同一次历史演示。仓库没有收录当时的临时项目和逐步模型回包，以下命令分别验证工作台中的关键操作，无法重新生成这七张图。

按[源码安装指南](../wiki/Getting-Started.md)安装依赖，在仓库根目录执行 `pnpm run web:build`。首次使用 Playwright 时如缺少浏览器，先运行 `pnpm exec playwright-core install chromium`。使用默认测试环境即可，无需模型密钥。

| 想验证的操作 | 可独立运行的命令 | 结果 |
| --- | --- | --- |
| 从空目录派工、同会话跨模块续改、失败接续 | `pnpm run test:web-modules` | 三个模块共用一个 Super。浏览器检查 HTTP、页面和 SVG 的数值从 12 变为 76，并核对原 Worker 身份、丢失回执和写回恢复 |
| 添加两条代码反馈、回执丢失后找回原请求 | `node --experimental-test-module-mocks scripts/web-showcase.test.mjs` | 两个 Worker 修改 `filter.js` 和 `highlight.js`，验证落盘结果、搜索行为和反馈只提交一次。需先指定截图目录 |
| 外部信息源、订阅、历史检索及 PR 记录 | `pnpm run test:web-external` | 本机回环事件进入工作台，检查消息、接收者及刷新后的状态 |

例如，在 macOS 或 Linux 的终端中执行以下命令，可以把三组测试的截图保存到同一个新目录。

```sh
export OMNI_WEB_SCREENSHOTS="$(mktemp -d)"
pnpm run test:web-modules
node --experimental-test-module-mocks scripts/web-showcase.test.mjs
pnpm run test:web-external
printf 'Screenshots in %s\n' "$OMNI_WEB_SCREENSHOTS"
```

Windows PowerShell 可先执行 `$env:OMNI_WEB_SCREENSHOTS = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))).FullName`，再执行相同的三条测试命令。输出中以 `orders-` 开头的图片来自三模块测试，`code-review-feedback.png` 来自代码搜索测试，`events-` 开头的图片来自外部事件测试。
