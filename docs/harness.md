# Nexus 工作台的 Agent Harness

[本地验收记录](evidence/harness-local.md)列出了原版对照、跨平台结果和真实模型检查范围。

本轮在 workplace-agent 的 eb3a113 上迭代。产品对话、后台持续任务、执行中心和电脑操作保留各自的授权入口。每一步都先核对用户允许了什么、哪些事实已经核实，以及还缺哪些回执。

## 从一条公告到本人私稿

以一个新目录为例。项目 PX-314 对应包装工段，授权物料 sorter 对应分拣单元。客户名册里有本人负责的 H-803，企业主体为 MFR-82。

| 当前可见内容 | 允许的下一步 | 信息不足时 |
| --- | --- | --- |
| 本轮公告提到包装工段扩建 | 核对委托范围、目录、时间和版本，随后查询本人名册 | 超出范围则静默结束，缺少有效原文则等待补证 |
| 名册确认归属且企业主体相同 | 用企业主体、客户编号和项目编号一起查询询价 | 主体不同就停止关联，归属冲突时不再查询价 |
| 历史询价与项目、物料和原文一致 | 建议核实规格变化，按配置接受模型复核 | 缺失、撤销、否认或物料不符时暂停备稿 |
| 已获备稿授权且复核通过 | 只生成本人私稿，在同一事务复核后写入 | 仅查证时只展示建议。用户确认保存的对话稿走单独的保存入口 |

[核查规则](../server/sales-evidence.ts)只根据已经返回的记录决定下一步。[调查入口](../server/harness.ts)只持有本轮获准的读取、复核和保存工具。目录、签名和仅查证标记由可信调用方提供，目标文本不授予权限。[演示数据](../server/samples.ts)仍使用合成客户。若要接入另一套 CRM，需由连接器保证本人归属、来源身份及版本单调性，提供项目和物料目录，再绑定实际可用的工具和事务。

[后台提交](../server/runner.ts)重新检查租约和授权，只回放当前范围允许取得的来源。静默、等待和重试结果也需符合合法的读取顺序。数据库按租户、任务代次和来源保留最高版本，一轮查不到资料不会抹掉此前版本。回退或同版异文会暂停自动领取并转人工。已失效的租约不能覆盖新任务。对话发起的仅查证模式可跨超时、回调和进程重启保留，直到撤销或重新委托。[确认保存](../server/chat/sales-tools.ts)还要核对当前来源和入库原件。

## 分析、查证与电脑操作

| 入口 | 实际检查 | 可复现用例 |
| --- | --- | --- |
| [执行中心](../server/kernel/agent.ts) | 用户提供核对样例时需通过试算。计算和公开查阅同时存在时，回答必须分别引用计算结果和可读取的原始资料 | [计算、引用与中止](../test/kernel-obligations.test.ts) |
| [结果核对](../server/kernel/guard.ts) | 逐句核对数字、符号、单位、资料编号。内置聚合区分组名、主指标和记录数。长表只给模型完整行，完整试算保留在运行记录 | [数字与证据](../test/kernel-evidence.test.ts) |
| [持续调查](../server/live/sources.ts) | 已知检索页只能提供线索。普通巡检和触发阈值后的扩查只使用取得的原文。没有原文时说明缺口 | [原文和授权](../test/live-sources.test.ts) |
| [商机调查](../server/live/research-crm.ts) | 区分未撤销、明确撤销和待核。已撤销项目在旧公告重现时仍暂停跟进，冲突标签不自动采信 | [状态和跨轮回放](../test/live-crm-status.test.ts) |
| [电脑助手](../server/agent/loop.ts) | 工具成功、失败和页面未变化由执行方标记。交还和纠正记录不能替代执行。检查点名的可读输入，漏读时提示具体文件，最多纠正一次 | [操作与交付](../test/agent-intent.test.ts)、[规划器](../test/agent-planner.test.ts) |

中文原文规则要求同一分句能把目标和事件联系起来。疑问、未证实的计划和多项目混写可能需要补证。检索页识别覆盖当前接入的服务，取得原文也不等于来源可信。数字核对不能证明所有文字判断正确。通用自编程序没有内置聚合的字段契约，仍需用独立样例和人工复核检查口径。

## 复核方式

建议在项目目录使用 Node.js 24.4 或以上版本。安装锁定依赖和 Chromium 后，下列检查不需要真实模型凭据。数据库测试使用专用的本地合成数据。

~~~sh
node --test --test-concurrency=1 test/harness-*.test.ts test/sales-facts.test.ts
node --test --test-concurrency=1 test/runtime.test.ts test/chat-sales.test.ts
node --test --test-concurrency=1 test/agent-intent.test.ts test/agent-planner.test.ts test/kernel-obligations.test.ts test/live-crm-status.test.ts test/live-sources.test.ts
node scripts/replay.mjs all --json
npm run verify
npm run e2e
~~~

[50 项边界用例](../test/harness-boundaries.test.ts)覆盖跨主体、版本、时间、缺失、取消和原文冲突。[原文变体](../test/sales-facts.test.ts)保持结构化字段不变，只替换公告、名册和询价中的原句，检查调查究竟停在哪一步。

[独立目录用例](../test/harness-contract.test.ts)另用五套项目和物料，分别切换两种授权与八种资料或工具状态，共 80 种组合。仅五种可以写稿。[计算回归](../test/kernel-obligations.test.ts)交叉替换七个组名、主指标和记录数，共 343 种组合，只有七种完全匹配。这两组分别计为一个自动化测试。它们用于发现回归，不能用于推算真实任务成功率或横评名次。

### 可选的真实模型检查

[检查脚本](../scripts/harness-smoke.mjs)仅在显式指定配置文件时调用 DeepSeek。它只向指定网关提交合成的发货表、试算和行业月报片段，网页由本地模拟。正常运行一次模型请求。若内置聚合与公开原文联合核对时出现金额、单位或字段错配，原模型最多再整理一次，输入材料保持不变。两次都未通过时保留原文和试算。脚本从同一文件读取 DEEPSEEK_OPENAI_BASE_URL、DEEPSEEK_MODEL 和 DEEPSEEK_API_KEY，不混用终端同名变量。模型接入配置只留在临时目录，凭据不会写入该配置。运行时会使用模型额度。

~~~sh
node scripts/harness-smoke.mjs --deepseek ../.env
~~~

兼容该参数的网关可在模型目录中显式设置 "thinking": "disabled"。未配置的模型不会收到此字段。变更模型配置会改变授权指纹，使用前需重新确认。模型截断、拒绝请求或证据不符时，检查会失败，程序不会切换模型。
