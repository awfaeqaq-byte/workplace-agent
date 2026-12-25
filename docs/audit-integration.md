# 四项业务流程与架构复用审计

**复验通过。** 2026-12-25 06:13 UTC，资源 `index-C7siV-yx.js` 对应的本机版本已通过首轮五项修正和审批字段核验。下文先保留首轮问题，文末列出复验依据和适用范围。

## 首轮结论

2026-12-25 06:02 UTC，在本机 4321 端口运行的 0.14 版本上，Chrome 完成了交期评审、经营分析、运价核算、政策复核四条主线。四页在 390 像素宽度下均无整页横向溢出。**接口回归脚本发现五项需要复核的结果**，包括两项业务状态冲突、一项交付历史约定、一项队列文字未更新和一项部署版本差异。另有一项政策审批字段命名建议。以下保留首测事实，不能视为后续构建的验收结果。

测试直接访问 `http://127.0.0.1:4321`，前端资源为 `/assets/index-BEIP5UTO.js`。健康接口报告 2 个 worker 和 PostgreSQL。API 使用新会话，每组各自持有 Cookie，桌面和手机模拟分别创建干净的浏览器上下文。未使用用户的既有会话，未关停服务，未改业务代码。身份切换验证的是演示角色的服务端读写限制，不涵盖真实企业登录。

## 复现与影响

| 标识 | 操作顺序和首测证据 | 影响与复测条件 |
| --- | --- | --- |
| M1 · 中 | 交期评审收到补充协议草稿，再模拟双方确认生效。以许宁读取 `GET /v1/flows/meeting`。`document` 已是 v4，`deadline` 已是下周一，`clause` 仍称全部本周五 17:00 前交付。见首测时 `server/flows/meeting.ts` 第 280 行。 | 交期证据互相冲突。页面在 `src/flows/Meeting.tsx` 第 120 行另写了 v4 文案，因此浏览器能显示正确日期。建议把旧约定单独标明，服务端返回有效条款，页面直接读取。应同时核对第一批不变、第二批顺延、旧核准作废。 |
| M2 · 交付历史 | 同一版合同上，许宁核准、林岚查看草稿，再关闭法务分享，推进至 13:30。日志保有交付和已查看事件，但 `delivered=false`、`seen=false`，又记录向许宁提醒。见 `server/flows/meeting.ts` 第 135、168 行。 | 当前访问权的变化使同版本已办事项重新触发提醒。原稿 A7a 已说明离线样例只保留提醒和停止记录，按现权重算交付。这是扩展到数据库后值得补足的边界。建议按合同版本保留最小交付回执，撤权继续隐藏草稿，换版再单独核准。 |
| S1 · 中 | 经营分析选择展会引流，第 30 天仅到 34 条，第 31 天仍缺 1 条，此时转人工。关闭转化查阅后 `fair.day` 从 31 回到 30。见 `server/flows/market.ts` 第 152、192 行。 | 原批次进度退回。数量和转化率已正确隐藏。建议将业务日期与敏感批次内容分开保留，复测撤权后日期和人工进度。 |
| P1 · 低 | 运价核算选择缺原通知，模拟 08:10 双回调，关闭允许备稿。`decision.draft=false`，但 `queue.notice` 仍为“试算稿待核对”。见 `server/flows/pricing.ts` 第 96、113 行。 | 后续消费队列文案的界面可能误以为有稿。当前页面使用决策字段，未发现发送报价或泄露旧稿。建议依据最新权限同步队列提示。 |
| C1 · 版本差异 | 政策复核的运行页面写“第 7 条 · 适用于订单确认页”。API 未返回 `announcement` 或 `comparison`。同时工作区 `server/flows/policy.ts` 第 31、37 行和 `src/flows/Policy.tsx` 第 64 行已有生效日与展示时点对照。 | 当前网页和 API 同属前一版，两者可以配合运行。更新时需同步构建前端和重启相应服务，复测第 7 条、第 2 版、2026-12-21 生效日期，以及核准前后展示时点差异从有到无。 |
| C2 · 命名建议 | 审批命令使用 `article:2`，传入 `article:7` 则返回 400。公告的条号是 7，版本是 2。见 `server/flows/policy.ts` 第 17 行和 `src/flows/Policy.tsx` 第 69 行。 | 现有页面能正确审批。接口调用者易混淆条号与版本。建议分别传 `article` 和 `announcementVersion` 并在后端核对。此项未计入脚本失败数。 |

### 已通过的路径

- 两份新会话互不影响。旧业务修订号与旧身份修订号写入均为 409。越出岗位的读取返回 404 和空对象。林岚不能重置场景或代法务核准，法务不能代产品登记测试。
- 会议转写重复送达不重复记句。另一位发言人代改时间仍是 15:00，本人更正取 14:00，身份或责任不清时转澄清。主持人拒绝、会中移除法务、撤回本场许可均限制读取。分享和拟稿分开处理。接收摘要后可保持无稿，客户邮件未发送。
- 星核得到 10%、12.5%、20% 的三季占比。7/35 静默，8/35 与 14/35 建议抽查。回调与定时合并，再次投递仍只提醒一次。34 条没有套用部分分母。公告撤回后转载不能复活旧依据。并列或分母为零时暂停。三项独立试验全部通过后才可登记模拟试用和回退。
- 乙线成本增加 400 元、毛利 800 元。互换条款后改查甲线，双锁价无外查。试算用量和单价不会改写供应商通知，旧修订号不能核对。单回调仍等第二项，双回调只复查一次，到期缺数转人工，收窄到甲线后旧回调无效。
- 政策征求意见稿不可审批。金额错误、合计隐藏、只改一页都无法登记发布。模拟续订页仍为 WEB-17 时复核失败，重测并登记新版本后重新逐页核实。仅核实一页时只完成一项，两个问题关闭后刷新仍保持结果。页面证据为结构化模拟快照。

## 架构与实际复用

按原稿 O3a、E2、E3 的对照范围，分别检查源码来源、运行时调用和验证边界。下表中带固定提交号的代码与用户 HTML 均可复查。产品文档链接来自原稿，用于识别设计出处。

| 来源 | 工作区可核对证据 | 复用边界 |
| --- | --- | --- |
| 用户原稿 A3、A4、A5、A7、A7a、O1a、R2a 相关脚本 | 脚本第 105–236、344–483、550–627 行与 `server/reference/{meeting,market,pricing}.mjs` 去掉头注释后的相应片段逐行一致，分别为 132、140、78 行，共 350 行。三份 `server/flows/*.ts` 在第 2 行分别导入对应文件。 | 原稿规则直接复用。转写适配、补充协议、持久化、权限投影、模拟试用、交互界面由本项目补齐。政策复核使用 A9 场景另建结构化核对逻辑。 |
| H6、R1 · Orca | 对比 [运行历史](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-background-run-history.ts#L1-L113)、[建议状态](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-look-around-state.ts#L60-L334)、[建议字段](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/shared/bots/bot-look-around.ts#L155-L248)，分别匹配 `server/upstream/orca/history.ts` 第 3–115 行、`suggestions.ts` 第 54–328 行、`support.ts` 第 46–139 行。`server/flows/memory.ts` 调用建议状态机，销售与工具检查复用支持函数。 | 确认直接摘用与适配，目录有 MIT 许可。只覆盖部分纯函数。H5 记忆整理与岗位限制另有实现。 |
| H1、H2、H3、H8 · nanoMuse | 参照 [主题投票代码](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/server/public_sources.py#L193-L243) 与 [相应测试](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/tests/test_public_sources.py#L292-L320)。`server/flows/discovery.ts` 先筛东区已确认记录、去重、计算行业票数。销售和记忆相关逻辑在 `sales.ts`、`harness.ts`、`flows/memory.ts`。 | 借鉴监测、关注、复核、主题扩展机制。未导入 nanoMuse Python 服务或历史数据。 |
| R2 · Hermes 第三方插件 Radar | [定时复核](https://github.com/Naroh091/hermes-proactive-radar/blob/f045ed4bca412f6113b0e2be50aae360345af8df/radar/pipeline/process.py#L658-L672) 和 [工具范围](https://github.com/Naroh091/hermes-proactive-radar/blob/f045ed4bca412f6113b0e2be50aae360345af8df/radar/jobs/firewall.py#L70-L78) 对应 `server/upstream/radar/review.ts`，由 `runner.ts`、`sales.ts`、`flows/discovery.ts` 调用。 | TypeScript 适配到期复核和工具白名单。原插件的完整模型规划、终端、浏览器与外部动作没有接入。 |
| O3a · OpenClaw | [默认关闭的巡检计划](https://github.com/openclaw/openclaw/blob/98f64c19afafd0109981e9721f9fc7ebae22d095/src/cron/default-proactive-job.ts#L109-L115) 对应 `server/upstream/openclaw/schedule.ts`。`server/sales.ts` 第 33 行显式启用林岚的演示委托。 | 适配任务字段、开关与时间槽。未接入完整上游网关或会话。 |
| R3、R4、R5 | [Persistent Agent](https://github.com/langchain-samples/Persistent-Agent/blob/main/docs/architecture.md)、[Orca 岗位安全文档](https://orca.dev/docs/bots/security)、[ego lite](https://lite.ego.app/document/en/docs/space) 对应 `server/store.ts`、`flows/oa.ts`、`flows/bid.ts` 的持久状态、角色裁剪和接管事件。 | 架构参考。第三方云桌面、账号与浏览器接管均为本地演练。 |
| R6 · 模型 | [Magpie](https://usemagpie.ai/docs/zh/start) 作为模型路由参考。`server/flows/evaluation.ts` 为网关情境演练，`server/eval/local.ts` 实际导入 Mastra 与 OpenAI Compatible SDK。 | 本机模型按显式配置调用。此审计未运行模型，未验证云端故障转移。 |
| R8、R9 | [事务发件箱](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html) 对应 `server/flows.ts` 同事务写入业务状态与 `deliveries`。按 [Attendee 转写事件](https://github.com/attendee-labs/attendee/blob/main/docs/webhooks.md#payload-for-transcriptupdate-trigger) 形状构造本地回调，`server/flows/meeting.ts` 核对名册和去重。 | 复用设计模式和消息格式。未验证真实交易送达、真实会议转写、外部回调签名。 |

E3 中新闻采集、知银记忆和审计复核只作设计参考。原稿 O5a 提到另一个联调包的 102 项检查，此次未取得该包，不能将本项目测试计成原包复跑。四条流程均为合成业务数据，结论不外推到真实企业授权、产品上线、长期运行或业务收益。

## 重跑

服务已运行时，在项目根目录用 Node.js 24 执行以下命令。脚本只访问 127.0.0.1，默认端口为 4321。其他本机端口可通过 `$env:NEXUS_AUDIT_PORT = '4322'` 等配置指定。脚本自行建立全新会话。省略最后一个参数会跳过原稿逐行比对。浏览器可由 `NEXUS_AUDIT_CHROME` 指定，也会尝试本机 Chrome、Edge 或 Playwright 自带 Chromium。

```powershell
node test/audit-integration.mjs "原稿所在目录\Nexus-Implementation-v0.14.html"
```

脚本在失败时以状态 1 退出，后续组仍会运行。首轮退出值为 1，未通过条目为 M1、M2、S1、P1、C1。也可用 `node --test test/audit-integration.mjs` 只核验运行服务和浏览器行为。

## 部署后复验

2026-12-25 06:13 UTC，独立访问同一端口的新版本 `/assets/index-C7siV-yx.js`。健康接口返回 0.14、2 个 worker 和 PostgreSQL。直接运行脚本并传入原始 HTML，三段规则共 350 行仍逐行一致，接口与页面复验未通过条目为 0，退出值为 0。随后显式设置 `NEXUS_AUDIT_PORT=4321`，通过 `node --test` 再次运行，未通过条目仍为 0。

| 复验项 | 新版实际结果 |
| --- | --- |
| M1 · 交期证据 | 许宁取得 v4 有效条款，列明第一批按原定日期，第二批改至下周一。页面和接口相符。旧版核准命令返回 409，重新核准后林岚取得新稿，销售已查阅标记清零，邮件未发出。 |
| M2 · 交付历史 | 林岚明确查阅后再关分享，13:30 时仍为已交付、已查看，无新增提醒。销售端只保留受限状态，不返回意见、草稿或合同。重开分享，再关接收，结果同样受限。恢复接收后已阅标记和本版草稿一致。 |
| S1 · 经营分析 | 在闭展第 7、30、31 天分别撤回转化查阅，日期均未退回。第 31 天仍缺 1 条时先转人工，随后撤权只显示查阅申请，批次数与转化数均已隐藏。重复撤权不改变状态，已撤权批次不能重投。 |
| P1 · 运价提示 | 双回调完成后关闭拟稿，队列提示为“试算结果待核对”，重新允许后为“试算稿待核对”，人工核对后提示清空。先关闭拟稿再收双回调也仅显示结果提示。 |
| C1 · 政策版本 | 页面和接口显示公告 v2、第 7 条、订单确认页、2026-12-21 生效。核准前确认合计展示时点存在差异，核准后差异消除，仍需完成测试、发布登记和两个问题页的上线复核。 |
| C2 · 审批字段 | `article=7`、`announcementVersion=2`、`internal=3.5` 同时匹配才能核准。旧请求结构、错误条号、错误公告版本、错误内部条款均返回 400，未改变流程修订号。 |

另做四组并发试验。每组将同一业务修订号的两条相同命令同时提交，均得到一次 200、一次 409，业务修订号只推进一次。会议核准只交付一次，展会复查只提醒一次，双回调只产生一轮核算，政策只登记一条发布记录。

Chrome 桌面以 1365 × 870 验证四条交互主线，另目视检查 1380 × 920 的四页首屏。390 × 844 手机模拟使用触控操作，分别跑通会议回放与核准、第 31 天补齐批次、08:30 缺证转人工、模拟发布旧版续订页后保留问题。操作前后均未发现整页横向溢出，四页首屏没有遮挡主要控件。最初使用同步勾选断言时，控件尚未收到后台回写，曾产生测试误报。改成等待对应业务文字和按钮出现后，再核对控件实际状态，连续两轮通过。

### 验收边界

- 使用独立新会话和演示身份，未从首轮旧会话升级数据。M2 核验的是同一合同版本已经人工查阅后再收紧分享或接收权，未将仅收到摘要等同于人工确认。
- S1 验证撤权前的人工转接提示、撤权后的日期和数据遮蔽。场景没有对接外部人工处理队列。政策页面使用虚构公告和结构化订单快照，未验证真实法规或生产系统。
- 并发试验仅覆盖单机同一修订号的双请求。没有中断主服务，未做多机故障、长期压力或在线升级试验。移动结果基于 Chrome 触控模拟，未使用实体手机。此次复验未执行模型推理、外部检索、对客发信或真实报价。
