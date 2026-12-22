# OWA GitAgent 实验汇总

数据目录：`C:\Users\Administrator\Documents\ChatGPT\omniCode\OmniOperatorCode\.experiment-output\owa-git-agent-live-formal-r4\experiment-1797929637931-32744`

| 指标 | 单位 | 常规组均值 | 常规组中位数 | 常规组 P95 | 介入组均值 | 介入组中位数 | 介入组 P95 | 介入组减常规组中位数 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| strict_success | ratio | 0.714 | 1.000 | 1.000 | 0.714 | 1.000 | 1.000 | 0.000 |
| scenario_outcome_success | ratio | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 0.000 |
| scenario_integration_success | ratio | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 0.000 |
| scenario_acceptance_success | ratio | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 1.000 | 0.000 |
| git_agent_input_tokens | tokens | 0.000 | 0.000 | 0.000 | 1616.333 | 342.000 | 6023.000 | 342.000 |
| git_agent_output_tokens | tokens | 0.000 | 0.000 | 0.000 | 248.857 | 120.000 | 706.000 | 120.000 |
| git_agent_model_time_ms | milliseconds | 0.000 | 0.000 | 0.000 | 2115.762 | 1997.000 | 3500.000 | 1997.000 |
| e2e_time_ms | milliseconds | 8549.333 | 5322.000 | 28104.000 | 5479.476 | 5246.000 | 6921.000 | -184.000 |
| development_time_ms | milliseconds | 3641.095 | 3305.000 | 4032.000 | 3360.571 | 3198.000 | 4039.000 | -274.000 |
| integration_time_ms | milliseconds | 4908.095 | 1751.000 | 19347.000 | 2118.905 | 1999.000 | 3503.000 | 65.000 |
| work_input_tokens | tokens | 3984.619 | 1482.000 | 15395.000 | 938.619 | 338.000 | 2119.000 | -405.000 |
| work_output_tokens | tokens | 726.571 | 245.000 | 3063.000 | 199.286 | 126.000 | 397.000 | -60.000 |
| total_tokens | tokens | 4711.190 | 1695.000 | 18458.000 | 3003.095 | 1517.000 | 7864.000 | -53.000 |
| peak_work_context_tokens | tokens | 3629.619 | 1089.000 | 13157.000 | 788.048 | 278.000 | 1691.000 | -181.000 |
| git_context_ratio | ratio | 0.020 | 0.001 | 0.105 | 0.000 | 0.000 | 0.000 | -0.001 |
| work_git_integration_ops | count | 1.857 | 2.000 | 3.000 | 0.000 | 0.000 | 0.000 | -2.000 |
| tool_error_count | count | 0.143 | 0.000 | 1.000 | 0.143 | 0.000 | 1.000 | 0.000 |
| merge_conflict_count | count | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| git_retry_count | count | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |

本文件只做描述性汇总，不替代正式统计检验。Fixture 模式结果不能作为真实模型效果证据。
