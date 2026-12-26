# 本机会议管家怎样参与、判断和跟进

一个销售岗位的管家从自己获准处理的会话进入会议。法务管家要了解一个问题，可以接受销售明确选出的原话，用法务自己的资料复查。星核、销售、法务分别使用本岗位的会话和职责，任何一方都没有默认的全场读取权。

## 先看一次实际流转

```mermaid
flowchart TB
  subgraph U["人的选择"]
    C["聊天 · 参会请求 / 导入录音"] --> P["本岗授权 · 纪要 / 提醒 / 复查 / 分享"]
    P --> T["选择声音或提交已定稿的文字"]
  end
  subgraph R["Runtime · 本机进程和会话"]
    T --> L["临时 LiveKit 房间<br/>每位发言人单独一路"]
    T --> B["浏览器 · 标签页 / 麦克风 / 文件"]
    T --> M["Mac 会议应用<br/>指定签名进程输出"]
    L --> W["Web Audio 分段"]
    B --> W
    W --> S["本机普通话识别<br/>Zipformer + 可选标点"]
    M --> S
    S --> A["未核对的片段"]
    T --> D["定稿字幕"]
    A --> V["本人校对"]
    V -->|"仅最新片段，另行同意"| D
    A --> E["本场内存中的逐字稿"]
    V -->|"原位更正"| E
    D --> E
  end
  subgraph H["Harness · 这句话允许触发什么"]
    D --> K["判定说话人、对象、承诺、时间与更正"]
    K -->|"独立许可"| J["本人提醒，或复查一次已有职责"]
    K -->|"歧义、冲突、条件"| Q["人工核对"]
    D -->|"发送人选 1 至 3 句"| X["受邀岗同意后，限时查阅"]
  end
  subgraph O["会后使用"]
    E --> F["停听、等尾句、核对版本、关闭会议"]
    F --> N["本机提炼 · 原话与分句"]
    F -->|"每次单独允许外发文字"| G["Codex 整理 · 校验行号和后续更正"]
    N --> Y["本人核对"]
    G --> Y
    Y --> Z["导出 Markdown 或保存本岗纪要"]
    Y --> Q
    J -->|"按原话和编号找回"| Q
    Q -->|"本人确认"| I["进入已有职责或建立新职责"]
  end
```

机器转写同时可以供人查看和校对，进入逐字稿本身不授予执行权。转写、自动提醒、复查本机资料、跨岗披露、联网整理、保存是分开的选择。关闭「结束时生成本机纪要」可只接收定稿字幕和临时建议。

## 与现有项目并排对照

| 环节 | 可复用的上游设计 | Nexus 接入与差异 |
| --- | --- | --- |
| 独立入会 | [LiveKit 自托管](https://docs.livekit.io/transport/self-hosting/local/) 提供房间和媒体转发，[JS SDK](https://github.com/livekit/client-sdk-js) 区分发布和订阅 | 直接用服务端 1.14.1 及官方客户端、服务端 SDK。[服务端](../server/meetings/livekit.ts)按本场生成短票据，管家只订阅、发言人仅发布自己的麦克风。限定本机回环地址。[连接及释放](../src/livekit-session.ts) |
| 第三方平台 | [Vexa v0.12.28](https://github.com/Vexa-ai/vexa/blob/v0.12.28/core/meetings/services/meeting-api/src/meeting_api/lifecycle/stop_router.py#L106-L166) 的停止操作按平台、原房号和账户处理，同一房间可能有其他机器人或预约 | 无法保证只停止 Nexus 这次连接，在线派出功能关闭。保留[版本核查和获准导出核对](vexa.md)。外部会议由人先入会，只接入主动选择的声音 |
| 网页两路声音 | [Addpipe](https://github.com/addpipe/getDisplayMedia-demo/blob/master/js/main.js) 和 [Recall.ai 扩展](https://github.com/recallai/Chrome-recording-transcription-extension/blob/main/src/offscreen.ts) 展示标签页与本地麦克风的授权和接线 | [浏览器采集](../src/meeting-audio.ts)保留分开的音轨和音量，麦克风默认关。只收会议标签，结束时关掉录音设备，释放锁前等队列清空 |
| 原生应用 | [AudioTee](https://github.com/makeusabrew/audiotee) 和 [Apple Core Audio Tap](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps) 的音频输出管道 | [Swift 辅助程序](../native/meeting-audio/main.swift)核对签名和进程，用户再确认后只听选定应用。应用音频不上传外部转写服务。实际进程分配和授权需逐个客户端验收 |
| 普通话转写 | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 提供本机推理与 [Zipformer CTC 权重](https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-ctc-small-zh-int8-2025-07-16) | [独立进程](../server/meetings/speech.ts)处理 16 kHz 单声道音频。输入有尺寸、并发和超时上限，写入前再查同一场授权。长录音分段，疑难词由本人校对 |
| 本机记录到纪要 | [Meetily](https://github.com/Zackriya-Solutions/meetily) 与 [听记](https://github.com/baigong-ai/Tingji) 提供本地会议记录、整理的产品参照 | [本机提炼](../shared/meeting-minutes.ts)保留原文位置与变更链。[可选模型整理](../server/meetings/brief.ts)输出结构化结果，缺乏支撑的行动降为待确认，关键引用不存在时拒绝结果。这两套判断均由 Nexus 实现 |
| 本机浏览器 | [Orca](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/orcad/browser-providers/chromium/external-chromium-snapshot-fallback.ts#L123-L165) 读取前后复核页面，[nanoMuse](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/tools/browser.py#L592-L626) 接管后重新读取现场 | [连续网页操作](local-web-continuity.md)用工作区、会话和页面版本校验上轮结果。新标签只点击一次。会议邀请走本机入口，不能把会议口令当搜索词 |

## 三个容易出错的地方

| 情况 | 应发生的事情 | 可复验的依据 |
| --- | --- | --- |
| 同一个人先说核对甲方，随后说乙方改期 | 甲方时间保持不动。对象不唯一时让本人核对。改期后又改回原时间，仍以最后一次更正为准 | [会中提醒](../test/meeting-room.test.ts)和[纪要与证据](../test/meeting-minutes.test.ts) |
| 同一句话包含承诺和未决问题 | 本机纪要按分句绑定。模型只给行号时，若对应多个事项，让本人选择原话。会中已建提醒按职责编号与原话找回 | [从纪要跳到已有职责](../test/meeting-recovery-browser.mjs) |
| 浏览器已发出结束请求，但响应丢了 | 先取得本场逐字稿和版本，核对后提交相同的结束编号。重试返回结束状态，不重开录音、不重新建任务。另一页无法提前封住正在采集的尾段 | [两页实际 WebRTC](../test/meeting-livekit-e2e.mjs)、[跨页与响应丢失](../test/meeting-recovery-browser.mjs) |

## 切换页面时，管家还在听吗

**切到其他浏览器标签页**时，现场听会、指定会议页、Mac 应用和已接通的本机会议室可继续收音，方便回到会议软件发言。原标签页标题会标明收音或收尾状态。「浏览器听写」使用另一套识别机制，切到后台即停止，仅保留已确认的句子。

**在 Nexus 内离开会议管家**时，[切页控制](../src/meeting-leave.tsx)根据本页实际活动处理侧栏、键盘搜索、浏览器返回和会后跟进入口。只打开空的会议室或已完成全部收尾时，可直接切换。

| 切换时的活动 | 选择离开后的处理 |
| --- | --- |
| 现场听会、共享会议声音、Mac 应用、管家所在会议页 | 停止采集，等候最后一段处理完成。管家离开本机会议室会断开连接。回来后要重新同意并选择音源 |
| 另一个标签页只负责发言 | 关闭该页麦克风。管家仍可听其他人，尚未交付的尾句可能缺失 |
| 正在导入录音或等待联网整理 | 可以取消剩余转写或停止等待整理。已经送出的原文无法撤回。回来后不会自动重新发送 |
| 正在提交字幕、结束会议、导入原文或保存纪要 | 可等成功回执后切换。失败时留在原页核对。点击「留在此页」可取消切换，已停止的采集不会重启 |

换岗、配对失效或撤权时，停止采集优先于切页确认。关闭或刷新整页时浏览器可能给出原生提醒。取消刷新会继续参会，确认刷新时由 [pagehide 处理](../src/livekit-session.ts)断开。强制关闭不能保证收齐尾句或找回未导出的内容。建议先点「结束并生成纪要」，核对后保存或导出。

构建前端后可运行 [`node test/meeting-leave-browser.mjs`](../test/meeting-leave-browser.mjs)，用合成音轨和受控响应验证切页、撤权以及字幕和纪要交付。装好本机语音组件和 LiveKit 后，在 17880、17881 空闲时另行运行 [`node test/meeting-leave-livekit.mjs`](../test/meeting-leave-livekit.mjs)，验证两个标签页的实际入会、取消刷新、停麦和资源释放。两项测试均使用临时数据库，不调用真实麦克风。

## 数据范围与保留时间

| 数据 | 保存位置 | 清理与使用 |
| --- | --- | --- |
| 实时声音 | 设备、浏览器、服务和识别进程的短期缓冲 | 本功能不把原始音频写进工作区。手工选择的原始录音保留在用户自己的位置 |
| 未发送的定稿字幕 | 本标签页当前工作区的内存，最近编辑后 15 分钟内可恢复 | 返回时先核对同一场仍在接收。只恢复文本，不自动提交或开麦。会议链接输入框、授权和口令均不随草稿恢复。识别出链接或访问资料的字幕不暂存 |
| 逐字稿与候选 | 本场服务内存，最长 4 小时、50 万字、3,000 段 | 正常结束取回当前页，服务端随关闭清除。撤销、到期、服务重启都会使暂存失效。会中另存的职责独立保留 |
| 纪要草稿 | 当前登录身份的当前标签页 | 换岗、刷新和关页前先导出。长会每个条目最多保留首句和最近七处引用，主题最多 5 条、其他类别各最多 24 条。完整发言另行导出 |
| 存档 | 本地 PostgreSQL，按工作区与岗位隔离 | 明确确认后保存，每岗 50 份。纪要含补充和有限的原话引用，不代替完整原文 |
| Codex 整理 | 当前配对的模型服务 | 每次仅传日期与当前原文，最长 30,000 字，另受请求体字节限制。是否允许外发由本人按单位规定决定 |
| 业务跟进 | 本岗已有的持续跟进系统 | 自动提醒每场最多 12 个。已由本人更改的事项不自动覆盖。跨岗接收方确认的职责也独立维护 |

「会议原文」和「我的补充」保留用户输入，不会自动删改。原文中的可疑访问资料会在本机提示核对。提示无法识别所有敏感内容，请在联网整理、保存或导出前检查全文。

### 本机怎样复测

在项目根目录执行 `npm run meetings:check` 和 `npm run meetings:verify`。安装、授权与支持的平台见[会议使用说明](meeting-room.md)。验收中的真实组件包括临时 PostgreSQL、Chromium、LiveKit、Web Audio 和本机普通话模型。麦克风输入、Mac 客户端与模型接口用受控数据替代。外部平台自动入会、真实会议声学条件、企业桌面权限和组织身份源没有包含在自动测试内。
