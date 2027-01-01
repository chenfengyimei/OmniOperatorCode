# 在 OmniOperatorCode 里跟进一次代码修改

[返回项目首页](../../README.md) · [English](../../README.en.md) · [工作台用户指南](../wiki/User-Guide.md)

这组截图展示了如何从主会话找到具体的代码改动，给不同文件留意见，再确认原来的 Worker 接着完成了修改。示例中的 `code-search` 是临时目录，里面只有两个待修改的 JavaScript 文件。所有画面都由 Chromium 直接截取正在运行的 OmniOperatorCode 工作台。

**演示范围**　任务消息通过工作台输入框发送。网关、会话、派工记录、批注和临时目录中的文件保存使用项目本身的实现。模型回复和补丁由本地测试脚本预设，隔离执行器由测试程序代替，图中「项目检查已通过」来自模拟回执。截图脚本还会独立核对文件内容和示例函数的行为。本次演示未连接付费模型、真实隔离环境或第三方账号。

## 1. 从主会话看任务分工

> 修复代码搜索。跨模块修改 filter.js 和 highlight.js，忽略大小写和首尾空格，空查询不返回结果。高亮全部匹配，保留原文。

在 Super 会话里展开派工记录，可以看到 Main 把筛选和高亮分别交给了谁。点「并排查看」，两个 Worker 的代码差异会同时出现在主会话旁。主会话下方显示本轮共修改 2 个文件，新增 8 行、删除 2 行。

![深色工作台里的 Main 调度记录和两个 Worker 的代码差异](images/latest/super-worker-split.png)

## 2. 查看 Worker 为什么这样改

打开 `filter.js` 对应的 Worker。顶部是 Main 发来的要求，下面是这个 Worker 的读取、编辑和子代理报告。展开「编辑文件」能看到空查询的处理逻辑。要继续讨论这个实现，可以直接在右下方给 Worker 发消息。

![筛选 Worker 展开的编辑记录和子代理对空查询的说明](images/latest/worker-tool-trace.png)

## 3. 在两处代码上留下反馈

在主会话回复下方点「查看变更」，开启「批量反馈」。这里分别选中两个文件修改后的第 4 行，要求支持区分大小写，并让高亮和筛选遵循同一选项。

![跨文件查看增删内容，在高亮函数的第 4 行添加第二条批注](images/latest/code-review-feedback.png)

点「加入消息」，展开输入框上方的「2 条代码反馈」。发送前可以修改文字、移除某条批注或补充总体要求。每条意见都保留了目标文件、行号和 Worker ID。

![主会话输入区汇集两条批注，右侧保留对应的代码差异](images/latest/feedback-compose.png)

## 4. 核对续改结果

两名 Worker 沿用第一轮的 ID。修改后，两个函数都接受可选参数 `matchCase`。原来的调用方式继续忽略大小写，传入 `true` 才会开启区分大小写。

| 搜索 `main` 时的选项 | 路径 `src/Main/main.js` 的高亮结果 |
| --- | --- |
| 默认 | `src/[Main]/[main].js` |
| `matchCase = true` | `src/Main/[main].js` |

![同一主会话里的两条反馈、原 Worker 的回报和第二轮 matchCase 差异](images/latest/review-result.png)

这次演示还模拟了一次连接中断。网关已受理批注，但浏览器没收到确认。工作台用原请求编号找回任务，整个过程中只提交了一次反馈。两条意见都出现在同一个后续回合里。

## 5. 从外部反馈进入会话

下面是另一个独立的本地场景。打开「外部委托事件 → 信息源」可以查看网站留言板、日报任务和订阅会话。

![外部委托事件中显示社区日报、产品留言板和订阅关系](images/latest/external-event-sources.png)

切到「接收记录」，可以看到网站留言进入日报 Worker，随后日报送达 Super。触发时无人订阅的留言仍保留在列表中。点接收会话可以继续追问。接入自己的仓库或网站时，请参阅[外部渠道指南](../wiki/Webhooks.md)。

![接收记录展示日报、网站留言以及每条事件的接收会话](images/latest/external-event-inbox.png)

## 复现截图

按[源码安装指南](../wiki/Getting-Started.md)安装依赖，在仓库根目录运行以下命令。首次使用 Playwright 时如缺少浏览器，先运行 `pnpm exec playwright-core install chromium`。

```sh
pnpm run web:build
shots=$(mktemp -d)
export OMNI_WEB_SCREENSHOTS="$shots"
node --experimental-test-module-mocks scripts/web-showcase.test.mjs
node scripts/web-external-ui.test.mjs
printf 'Screenshots in %s\n' "$shots"
```

- [代码协作脚本](../../scripts/web-showcase.test.mjs)生成前五张图，核对两轮文件内容、两名 Worker 的身份和断线后的反馈请求次数。它使用 Node.js 单独验证预设示例函数对空查询、首尾空格、大小写、重复匹配和字面量点号的处理。
- [外部事件脚本](../../scripts/web-external-ui.test.mjs)生成信息源和接收记录等截图。这里选用 `events-sources.png` 和 `events-inbox.png`，分别存为 `external-event-sources.png` 和 `external-event-inbox.png`。
- 每次运行都会创建独立的临时项目和用户档案，时间、会话 ID 和部分回报的先后顺序会变化。命令只向指定目录输出截图，不会覆盖本页图片。
