# 从一条需求到四趟调度

[返回项目首页](../../README.md) · [查看本轮代码差异](images/changes.png) · [下载后运行 BayCycle](baycycle.html)

早上八点，中央车站只剩 1 辆单车。附近有车可调，但调空一个站点只会把问题转移到另一处。我们在 **BayCycle 湾岸单车** 这个小项目里，让 Super 协调两个 Worker，分别解决「能调多少辆」和「从哪儿调」两个问题。

**如何阅读这次记录**　截图来自同一次本机 Chromium 会话。发送、审批、派工、Worker 续聊、差异查看和临时项目保存都经过工作台。为避免使用付费账号，`local-demo` 使用预设回复，工具记录和项目检查结果由[测试执行器](../../scripts/web-main-fixture.mjs)提供。截图中的用时和「测试通过」只适用于这次演示。文末另列实际运行保存代码的结果。

## 当前工作台截图

README 首页使用的六张截图来自当前 `optimize` 工作树的浏览器回归。主会话场景由 `scripts/web-main-ui.test.mjs` 生成，外部委托事件场景由 `scripts/web-external-ui.test.mjs` 生成。两套测试使用本地回环模型、合成执行器和临时目录，不读取用户项目或外部密钥。

```sh
OMNI_WEB_SCREENSHOTS="/tmp/omni-readme-shots" \
  node --experimental-test-module-mocks scripts/web-main-ui.test.mjs
OMNI_WEB_SCREENSHOTS="/tmp/omni-readme-shots/external" \
  node scripts/web-external-ui.test.mjs
```

| 画面 | 说明 |
| --- | --- |
| [Super 汇总](images/latest/super-summary.png) | Main 收到两个模块 Worker 的回报并显示文件统计 |
| [Worker 工具链](images/latest/worker-tools.png) | Worker 的读取、编辑、检查和 Subagent 回报 |
| [变更审阅](images/latest/change-review.png) | 按文件展开差异并添加批量反馈 |
| [并行工作台](images/latest/multi-worker-workspace.png) | Main 与两个 Worker 的分屏布局 |
| [外部信息源](images/latest/external-events.png) | 信息源分类、订阅会话和运行状态 |
| [接收记录](images/latest/event-inbox.png) | 事件内容、来源和投递状态 |

这些图片是可重复生成的演示证据。它们展示当前 UI 的真实布局，不代表真实供应商、第三方账号回调、真机签名或整日稳定性验收。

## 1. 在 Super 里描述需求

临时目录有两个现成的 JavaScript 文件。原来的 `balance.js` 直接用库存减 6，会把恰好有 4 辆车的站点也算成缺车。`routes.js` 只返回空清单。

> 给湾岸单车做早高峰调度。跨模块修改 balance.js 和 routes.js。少于 4 辆的站补到 6 辆，调出站至少留 8 辆。先补缺车最多的站，就近调车，车不够时列出缺口。

在默认的「请求批准」权限下，工作台列出模型和两个目标文件。核对后点击「允许并保存」。

![用户原始需求以及包含 balance.js 和 routes.js 的审批卡](images/approval.png)

## 2. 看 Main 把任务交给谁

展开「执行中」可以看到两条派工记录。点开其中一条，就能读到 Main 交给这个 Worker 的文件和原始任务。两个 Worker 同时处理各自的模块，这时仍可以给 Main 发消息。

![主会话展开 routes.js 的派工内容，下面还有 balance.js 的派工及两个会话入口](images/dispatch.png)

## 3. 核对两名 Worker 的回复

点「查看 Worker 会话」进入右栏。每个 Worker 有独立的会话和工具记录。这里两名 Worker 各收到一份临时子代理的调查结果，负责整合的 Worker 还显示了共同检查。

| 库存规则 · `balance.js` | 路线分配 · `routes.js` |
| --- | --- |
| ![库存 Worker 展开的编辑补丁、检查和子代理报告](images/balance.png) | ![路线 Worker 的文件读取、编辑和子代理报告](images/routes.png) |
| 库存按三个区间计算。少于 4 辆补到 6 辆，4 到 8 辆保持原状，超过 8 辆才允许调出。 | 先按缺口从大到小排序，再按直线距离找车。每次调车都扣减可用库存，未补足的数量记入 missing。 |

## 4. 回到主会话看结论

Main 收到两份建议后，把结果归纳为补车规则和调度顺序，并说明附近车源不足时会发生什么。回复下方保留两个 Worker 的入口和本轮修改统计。

![主会话展开两条派工、两份回报、最终总结及本轮文件统计](images/summary.png)

还可以向原 Worker 追问。这里在库存 Worker 的会话里切换到 Chat，核对容易写错的边界。

> **用户**　一个站点恰好有 4 辆车，需要补车吗？
>
> **Worker**　不用。4 辆正好在保留区间里，既不补车也不调出。只剩 3 辆时，才会一次补 3 辆到 6 辆。

![库存 Worker 在同一会话里回答边界问题，下方仍可继续输入](images/follow-up.png)

## 5. 看实际保存的代码

点击主会话回复下方的「查看变更」。两个文件共 **新增 20 行，删除 2 行**。先看 `balance.js` 第 2 行的 `bikes < 4`，再看 `routes.js` 里每次配车后的库存扣减。同一辆车不能分给两个站点。

![右栏变更页显示两个文件的逐行差异、总计和各文件增删行数](images/changes.png)

两个文件都已在临时项目里读回核对，并分别通过 `node --check`。这一步只查语法。下一步用八个虚构站点实际运行函数，核对调度结果。

## 6. 试着执行四趟调度

将 [baycycle.html](baycycle.html) 下载到本地，或直接从克隆的仓库中打开 `docs/showcase/baycycle.html`。无需启动工作台或连接模型。地图和操作面板是为讲解另写的界面，里面的 `balance.js` 和 `routes.js` 两段代码与工作台保存的文件逐字一致。

![车源充足时的调度清单，中央车站、设计学院和创意园需要补车](images/baycycle.png)

点「执行下一趟」，看地图上的库存变化。中央车站最缺车，先从海湾公园调入 5 辆。最后一站需要 3 辆，西码头只能调出 2 辆，剩下 1 辆由海湾公园补上。

| 已在浏览器中逐趟执行的场景 | 总需求 | 实际调动 | 四趟结束后 |
| --- | --- | --- | --- |
| 车源充足 | 12 辆 | 12 辆 | 三个缺车站各有 6 辆，片区总数保持 52 辆 |
| 车源不足 | 12 辆 | 6 辆 | 中央车站补足，设计学院和创意园各缺 3 辆，片区总数保持 46 辆 |

切换场景会重新计算计划，「重置」会恢复当前场景的起始库存。两组场景中的调出站都保留了至少 8 辆车。这里按地图直线距离就近分配，未考虑路况、车载容量或全局最短路径。

## 自己试一次

准备一个新的空目录，将下面两个起始文件放在目录根部。按[快速开始](../../README.md#快速开始)启动工作台，选择这个目录，连接支持工具调用的模型，在 Super 中发送第一步的需求。使用自己的供应商可能产生费用，回复和代码也会随模型变化。

**balance.js**

```js
function balance(bikes) {
  return bikes - 6;
}
```

**routes.js**

```js
function routes(stations) {
  return { trips: [], missing: [] };
}
```

可以先检查三个输入。`balance(3)` 应返回 `-3`，表示还需 3 辆。`balance(4)` 应返回 `0`。`balance(9)` 应返回 `1`，表示只能调出 1 辆。继续修改时可以直接在原主会话补充要求，或在相应的 Worker 会话里继续开发。

[工作台操作手册](../specifications/WEB.md) · [查看模型和项目权限](../specifications/WEB.md#设置模型并发送消息) · [返回首页](../../README.md)
