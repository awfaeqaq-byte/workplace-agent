# 现有企业会议中的独立管家

**目前可以离线核对 Vexa 导出的会议记录。在线入会保持关闭。** 已验证的独立参会入口是 [本机 LiveKit 会议](livekit-meeting.md)。在已有企业会议中，可使用会议标签的声音或经授权的转写导出。

## 为什么没有给外部会议加一个入会按钮

核对版本为 [Vexa v0.12.28](https://github.com/Vexa-ai/vexa/releases/tag/v0.12.28)，提交 `f1a62fbbdfd2c98cb162582d82c31fe8102acc89`。仓库采用 [Apache 2.0](https://github.com/Vexa-ai/vexa/blob/v0.12.28/LICENSE)。平台接入、模型及其他依赖仍需核对各自条件。

| 阶段 | 上游行为 | 对 Nexus 的影响 |
| --- | --- | --- |
| 派出机器人 | [POST /bots](https://github.com/Vexa-ai/vexa/blob/v0.12.28/core/meetings/services/meeting-api/src/meeting_api/bot_spawn/router.py#L266-L275) 返回 201，同一用户重复派入在冲突时可返回 409。机器人可能仍在等候室。 | 不能把创建成功当作主持人已放行。请求超时也不能盲目重发。 |
| 确认是哪一场 | [继续参会](https://github.com/Vexa-ai/vexa/blob/v0.12.28/core/meetings/services/meeting-api/tests/test_continue_meeting.py#L45-L73) 可以复用会议编号，每次另建一个连接。已有预约也可能被承接。 | 房间链接和会议编号均不足以确认连接唯一性。需要本次创建回执及连接信息。 |
| 读取文字 | 实际[网关路由清单](https://github.com/Vexa-ai/vexa/blob/v0.12.28/core/meetings/routes.v1.json#L204-L210) 提供 [GET /transcripts/by-id/{meeting_id}](https://github.com/Vexa-ai/vexa/blob/v0.12.28/core/meetings/services/meeting-api/src/meeting_api/collector/app.py#L137-L165)。按平台和房间读取会选最新记录。 | 只接受按编号导出的结果，核对账户、会议行、时间、片段和连接。共享记录、重复片段或未定稿内容需另行人工处理。 |
| 撤销授权 | [停止路由](https://github.com/Vexa-ai/vexa/blob/v0.12.28/core/meetings/services/meeting-api/src/meeting_api/lifecycle/stop_router.py#L106-L166) 对同一账户、平台、会议号下的全部未结束记录生效，包含等候中的机器人和预约。 | 停止一场可能误伤另一个机器人或取消预约。即使刚查过状态，另一个请求也可能在停止前抵达。[上游测试](https://github.com/Vexa-ai/vexa/blob/v0.12.28/core/meetings/services/meeting-api/tests/test_stop_route.py#L148-L175) 明确要求这个行为。 |

审阅时同时对照了 [API 1.5.0 声明](https://github.com/Vexa-ai/vexa/blob/v0.12.28/core/gateway/contracts/api.v1/api.schema.json)、已挂载路由和实现。声明中的部分路径与实际挂载不同。单独部署一套实例可以隔离企业间数据，但共享账户依然可能同时有日历预约和人工派出的机器人。

## 检查自托管源码

在本机准备官方发布包解压目录或对应提交的完整检出，然后在 Nexus 项目根目录运行以下命令。无需启动 Vexa，也不读取其凭据。

```sh
node scripts/vexa-check.mjs verify /path/to/vexa-0.12.28
node --test test/vexa-offline.test.ts
```

检查器将 10 个关键文件的 SHA-256 与审阅时的官方源码逐字节比较，覆盖许可证、接口声明、路由、派出与停止逻辑、转写读取和上游回归测试。匹配时返回 `exactMeetingRead: true`、`instanceStop: false`、`onlineEnabled: false`。未知版本、文件缺失或摘要不符会退出并保持在线入口关闭。该结果只针对关键源码，无法证明正在运行的镜像和服务器配置与之相同。

测试用进程内的 HTTP 服务重现创建冲突、同一会议链接下多条历史转写、检查后新加入机器人和未开始预约的场景。它不会向真实 Vexa 或会议平台发请求。

## 将已授权的 Google Meet 导出转成待核对文本

仅适用于你已获准处理且由本账户创建的单次会议。通过管理员批准的途径取出同一场会议的三份原始 JSON 响应，保存在受控本机目录中。请勿将导出资料放进 Git 或发给无关人员。

| 文件 | 内容 |
| --- | --- |
| `receipt.json` | 原有的创建回执，`data.sessions` 恰好只有一个连接编号。没有回执时不要重新派出机器人 |
| `meeting.json` | 按同一编号获取的 `GET /meetings/{meeting_id}` 完成记录，必须为自有记录 |
| `transcript.json` | 按同一编号获取的 `GET /transcripts/by-id/{meeting_id}` 完成转写，片段须有唯一编号和定稿标记 |

```sh
node scripts/vexa-check.mjs review --authorized \
  /private/path/receipt.json /private/path/meeting.json \
  /private/path/transcript.json /private/path/review.txt
```

命令仅在本机读文件，不登录服务、派出机器人、读取 API 密钥或更改会议。输出文件必须是新文件，只含按时间排列的发言。请人工核对后，在「会议跟进 → 会议原文 → 追加文本或字幕」导入。超出 4 小时、3,000 段或 30,000 字，或含检测到的凭据、链接和异常分行时会停止处理。

原始文件可以被编辑，且上游的最终转写没有强制要求每段携带连接编号。离线检查无法证明来源或发言人身份。请保留原始依据，只把输出当成待核对材料，不自动用于跟进或执行。

## 上线条件

1. 由企业管理员指定本机私有实例，独立的最小权限账户，禁用同账户其他入口和日历派入。优先要求上游提供按唯一实例或原子匹配条件停止的接口，并验证拒绝替换后的实例。Nexus 不持有上游管理员凭证。
2. 逐场确认岗位、参会人同意、可见机器人名、平台及会议编号。说明哪些信息发给实例、目标平台和转写服务，明确保存与清除期限。默认不录音，不接收带口令的链接。
3. 做真实隔离验收，覆盖重复邀约、主持人拒绝、同链接历史、切换身份、停止失败和进程崩溃。必须确认机器人确实离开。遇到归属不明时立刻停止读取，向用户说明状态。

[官方自托管说明](https://docs.vexa.ai/deployment) 覆盖 Docker 和转写服务的部署。使用托管语音识别会改变音频去向。[等候室与故障说明](https://docs.vexa.ai/troubleshooting) 也指出，入会可能需要主持人放行。本次仅核验源码、离线文件和隔离测试，未连接真实外部会议。
