# 从空目录到订单平台

[返回项目首页](../../README.md) · [查看当前截图目录](images/latest/)

这次展示使用一个比单文件示例更接近真实开发的多模块项目。目标是从空目录建立一个订单平台，前端页面、后端接口和可视化图表分别交给三个 Worker。第一批创建项目骨架并保存，第二批复用原来的 Worker，把三个模块一起更新到本月订单数据。

## 实际运行范围

本轮由 `scripts/web-modules.test.mjs` 在真实 Chromium、产品网关、项目存储和工作台协议上运行。模型是本地回环 SSE，执行器是测试装配的隔离替身，项目目录是临时目录。它验证了消息提交恢复、三模块派工、Worker 复用、批次续接、代码写回、项目检查、浏览器预览和 Main 追问。它不代表付费供应商、真实第三方账号或三平台发行包验收。

```sh
pnpm run web:build
OMNI_WEB_SCREENSHOTS="/tmp/omni-large-demo-shots" \
  node --experimental-test-module-mocks scripts/web-modules.test.mjs
```

测试输出的工作台截图已经复制到 [`images/latest`](images/latest/)。订单运营控制中心是基于这次多模块结果制作的自包含产品演示页面，截图由 `scripts/showcase-screenshots.mjs` 通过 Chromium 实际打开生成。它是 README 的产品形态展示，不是一次真实供应商会话自动生成的业务页面。外部委托事件截图由 `scripts/web-external-ui.test.mjs` 生成。

## 1. Main 识别跨模块目标

用户消息要求同时修改三个模块，且明确了接口关系、初始数据、后续更新和验证要求。Main 没有把任务压成一个文件，而是建立三个可复用的 Worker 会话。

> 从空目录开发一个订单平台。前端显示订单总数，后端提供 `GET /orders`，可视化模块用柱状图展示数量。先展示本周 12 单，再跨模块更新为本月 76 单，保留测试并核对接口、页面和图表一致。

## 2. 派工和批次续接

派工记录保留了 `frontend`、`backend` 和 `visualization` 三个 Worker。一个 Worker 报告后，其他模块可以继续执行，主会话会标出已经回报和转入下一批的模块。

![Main 派遣前端、后端和可视化 Worker，并显示批次续接](images/latest/worker-handoff.png)

## 3. 三个模块写回并汇总

第一批创建前端页面、主题样式、后端接口和图表脚本。项目检查通过后，Main 在同一会话中列出四个已保存文件和三个 Worker 的回报。后续追问可以继续查询原 Worker 的工具记录，不会丢失开发上下文。

![Main 汇总三个 Worker、四个保存文件和项目检查结果](images/latest/project-summary.png)

## 4. 复用 Worker 查询历史

用户追问前端 Worker 的工具调用数量和检查状态。Main 查询已经保存的执行记录，返回 262 个工具调用、退出码 0，并说明图表模块已经接续到第二批。这一步展示了 Main 与 Worker 的职责分离，以及跨批次记录可恢复。

![主会话追问 Worker，并返回完整工具记录和批次状态](images/latest/worker-history.png)

## 5. 查看生成结果

测试场景先生成订单接口、前端页面和图表脚本，再把前端、后端和图表一起更新到本月 76 单。最终结果进入一个完整的订单运营控制中心。页面使用演示数据，目的是展示 Agent 完成多模块项目后可以交付的产品形态。

![订单运营控制中心总览，包含 KPI、订单趋势、渠道分布、AI 洞察、实时协作流和重点订单](images/latest/commerce-overview.png)

点击页面中的「查看 Agent 工作流」可以打开交付编排视图。它展示 Main 的执行链路、三个 Worker 的状态、工具调用数量和写回交付回执。

![订单平台的跨模块交付编排视图，展示 Main、三个 Worker、检查结果和写回回执](images/latest/commerce-orchestration.png)

最终模块结果如下。

| 模块 | 负责内容 | 最终结果 |
| --- | --- | --- |
| `frontend` | 页面、样式、运营卡片和浏览器预览 | 生成完整订单运营控制台 |
| `backend` | `GET /orders` JSON 接口 | 返回 `{ count: 76 }` |
| `visualization` | 趋势图、渠道图和数量标签 | 图表与 76 单接口数据一致 |

可以直接打开 [订单运营控制中心](commerce-control-center.html) 查看交互页面。页面不依赖网络和模型密钥，左侧「总览」与「Agent 协作」可以切换。

## 6. 外部委托事件

同一工作台还可以查看外部信息源和接收记录。下面的图片来自当前外部事件浏览器回归，展示来源分类、订阅关系、历史记录和投递状态。真实 GitHub、Gitee、飞书和 QQ 回调需要用户配置凭证后单独验收。

![外部委托事件的信息源与社区事件记录](images/latest/external-events.png)

![外部委托事件收件箱显示来源、内容和投递状态](images/latest/event-inbox.png)

## 截图复现

```sh
OMNI_WEB_SCREENSHOTS="/tmp/omni-large-demo-shots" \
  node --experimental-test-module-mocks scripts/web-modules.test.mjs
OMNI_WEB_SCREENSHOTS="/tmp/omni-large-external-shots" \
  node scripts/web-external-ui.test.mjs
OMNI_SHOWCASE_SCREENSHOTS="/tmp/omni-commerce-shots" \
  node scripts/showcase-screenshots.mjs
```

两套脚本使用临时项目和本地回环模型，不读取用户项目，不提交远端，也不会把测试凭证写入仓库。
