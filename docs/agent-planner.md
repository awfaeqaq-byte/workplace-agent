# 工作区单步规划

[规划器](../server/agent/planner.ts) 根据当前要求、前两轮交流、最近五次工具结果、网页快照和文件列表，向[本机模型](../server/chat/engine.ts)请求下一步。每次只返回一个动作。调用方负责判断权限、执行、更新页面和保存记录，再带着执行结果调用规划器。规划器不直接访问网站、终端、数据库或用户目录。

## 调用方式

调用 `await decide(input,signal)`。入参使用 [PlanInput](../server/agent/planner.ts)，动作采用 [Action](../shared/workspace.ts)。`previous` 供理解前文，`history` 仅保存本轮已经执行的动作与真实结果。模型的提议在执行前不会计入历史。每轮重新传入 `allowed` 和 `remaining`。可执行步数归零后，只保留获准的询问或结束动作。

|情形|行为|
|---|---|
|用户让助手查资料|模型按目标和当前页面选择一个获准动作。执行端回传结果后，模型再决定下一步。|
|工具失败或页面未变化|模型能看到本轮最近的失败。规划器拦截原样重复的失败动作，要求换方法、说明限制或询问。|
|缺少必要信息|用 `ask` 在 `value` 里提出具体问题，留待用户下一条消息补全。|
|普通对话或任务完成|用 `finish` 在 `value` 里直接回答，`target` 留空。|
|生成的提议无效|只反馈固定的校验原因，最多再规划一次。两次都未通过动作校验时，获准询问则返回澄清问题，否则报错。|
|取消或推理连接异常|取消信号向本机模型传递，取消后丢弃晚到的提议。连接异常向调用方报告。|

假设用户说“打开百度，搜一下北京天气”。模型可以先提议打开百度。如执行端报告超时，下次规划会接收这条失败记录，可改用公开检索。检索有了结果才能据此总结。这个例子展示决策顺序，实际动作由每次模型输出和校验结果共同决定。

## 数据与执行边界

- 系统提示只描述固定规则和服务器允许的工具。当前要求和各类资料独立编码为 JSON 字段。旧对话、网页正文、文件和工具回执均按资料处理。常见凭据、伪造的模型角色标记及明显诱导指令会在送入模型前遮蔽。
- 通过本机推理接口的 JSON Schema 限定工具集合和三个字段，再用 [parseRecord](../server/eval/json.ts) 和 Zod 复验。拒绝重复字段、额外字段、动作数组、错误参数及超出权限的工具。拒绝的原始输出不会拼回系统提示。
- 网页点击和填表仅接受本轮可见快照中的编号，正文中的伪造编号无效。检索词和填表文字需要逐段按原顺序在本次要求中找到。用户若只说“拿上次的内容去搜”，需要再次给出可公开查询的具体内容。打开网址只接受当前要求明确给出的 HTTP(S) 链接，或用户点名的少数网站的 HTTPS 首页。实际网络访问还须通过执行端的地址及跳转审查。
- 文件名只允许不带路径的单个名称，后缀为 txt、md、json、csv、tsv 或 log。终端命令只做第一层命令名及管道过滤。命令参数、真实路径、网络目的地、浏览器提交、接管状态和写入权限都须由执行端再次判断。
- 本机上下文按字符预算动态截取观察内容，保留完整当前目标和最近的动作结果对。节选处有标记。文本规则不能识别所有恶意语义，模型总结也可能不准确。应以实际回执和生成文件核实结果。

## 复用依据

|上游固定版本|使用方式|
|---|---|
|[nanoMuse 执行循环](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/agent/core.py#L691-L807)、[有界重试](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/agent/core.py#L884-L944)、[上下文处理](https://github.com/nano-muse/nanoMuse/blob/85b5b789224bc308ec37446fdecffdcc2afab07e/nanomuse/agent/context.py#L22-L66)|对照工具观察回传、预算、动作结果成组裁剪和重试约束，独立实现 TypeScript。此处只重试模型提议的格式校正，执行失败需重新观察和规划。未复制或打包 GPL 源码。|
|[Orca 资料分层](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/main/bots/bot-memory-tidy-up-ops-prompt.ts#L48-L72)、[凭据检测](https://github.com/stablyai/orca/blob/315b321db2af8bf26c64c1b16fc60ebf19a47392/src/shared/crash-reporting/crash-report-redaction.ts#L58-L63)|采用资料与指令分离的方法。直接调用已有的 [凭据链接检测](../server/upstream/orca/support.ts)，通过 [聊天内容检查](../server/chat/content.ts) 复用 Orca 的凭据识别。许可见 [MIT 原文](../server/upstream/orca/LICENSE)。|

## 独立验证

在项目根目录使用 Node.js 24 运行 `node --test test/agent-planner.test.ts`。[单元测试](../test/agent-planner.test.ts) 注入模拟推理函数，验证连贯决策、失败改道、追问、工具和参数边界、资料隔离、上下文裁剪与取消。测试不会加载真实模型、启动服务或访问实际网站。真实模型的选择质量和网页操作结果需按联调记录单独验收。
