# OWA × GitAgent 社交媒体图片

这张图片用于发布 OWA 代理介入机制的真实模型研究结果，画布为 1600 × 900，适合 X 的横向图片。

## 最终成果对比图

中文版本 `owa-git-agent-overview-zh.png`

英文版本 `owa-git-agent-overview-en.png`

两张图都恢复了完整的差值对比，包含成功率、Work 输入输出、峰值上下文、总 Token、耗时和 Work Git 操作。SVG 源文件与 PNG 成品同时保留，便于后续改文案或调整尺寸。成品由确定性的 SVG 页面通过 Chrome 截图生成，避免生成式图片的文字和网格误差。

## 详细统计表

如果需要展示均值、中位数和 P95，可以使用下面两张语言独立的补充表：

- `owa-git-agent-detailed-stats-en.png`
- `owa-git-agent-detailed-stats-zh.png`

两张表的数据完全一致，介入组的三列使用同一高亮区域，英文版和中文版没有混排。

## 成功率表

成功率表也提供两种语言版本：

- `owa-git-agent-success-probability-en.png`
- `owa-git-agent-success-probability-zh.png`

表中只保留按场景预期口径统计的结果、开发、Git 集成和最终验收成功率。严格正向发布率不放入发布图。

## 图片中的口径

- 42 次运行，常规组 21 次，OWA 介入组 21 次
- 按场景预期结果成功率，两组都是 100%
- Work 输入 Token 均值从 3,984.62 降至 938.62，下降 76.4%
- 峰值上下文从 3,629.62 降至 788.05，下降 78.3%
- 总 Token 均值从 4,711.19 降至 3,003.10，下降 36.3%
- GitAgent 的 Token 与模型时间已经计入介入组总量。模型时间均值为 2.12 秒，P95 为 3.50 秒
- S3 的 `conflict` 和 S5 的 `rejected` 都是负向场景的预期结果，按场景口径计为成功

## X 配文草稿

> We measured OWA agent intervention with 42 controlled runs.
>
> The intervention changed context ownership:
> • Work input tokens −76.4%
> • Peak context −78.3%
> • Total tokens, including GitAgent, −36.3%
> • Scenario-aware handling 100% in both groups
>
> Git work moved to a specialized agent with its own context and operating rules, then returned a verified result to Work.
