# 在聊天里连续使用本机浏览器

在已配对的本机 Codex 工作台里，打开「和管家对话」，资料来源保留「自动选择资料」。输入指令后先看输入框上方的预览，发送时才启动工作区。选「仅对话」可取消网页操作。电脑模式里可以收起画面，随时接管或停止。

## 先用四句话验证

| 发给管家的话 | 可以检查的结果 |
| --- | --- |
| 开网页搜 bilibili | 预览显示本机站点目录匹配到 www.bilibili.com。发送后打开官网。需要搜索结果时，改说「用百度搜 bilibili」。 |
| 站内搜索机械臂 | 在刚核对过的 B 站内检索。回复列出当前可见的最多三个标题，下面的序号按钮只填草稿。 |
| 打开第一条并读取标题和正文 | 再次核对第一条的标题和链接，打开后读取新页面。视频页优先提取可见简介，不会播放、转写或声称看过视频。 |
| 总结一下 | 仅把已核对的标题和可见文字交给 Codex。页面正文、结果标题和完整文章的证据范围不同，回复会注明适用范围。 |

也可一句完成「在 B 站搜机械臂，打开第二条，读取标题和正文，保存为 核对.txt」。有文件功能的工作区会新建并读回文件，在「文件」中查看。只支持明确指定的新 .txt 或 .md 文件，已有同名文件不会被覆盖。本机临时浏览器没有文件功能。

「再搜一下机械臂维护」「改搜机械臂报价」沿用刚核对的 B 站或百度页面。遇到其他站点会请你指定搜索范围。普通「搜索机械臂」使用预览显示的百度。可用「往下翻一页」「读取当前页的标题」「重新读取当前页面」继续检查现场。

## 数据和控制权

- 独立 Chromium 不读取日常浏览器登录态。公开网页和搜索引擎会收到网址或查询词。页面脚本、登录、支付及任意表单提交均受限。脚本渲染、验证页和网站限流可能导致没有可核实的结果。
- 页面标题、回复、操作记录和引用保存在本机会话中。未选链接的地址和点击编号只存在当前工作区内存里。仅搜索、导航、指定序号、读取和保存无需调用模型。
- 只有明确要求摘要时，这条本机流程才将标题与可见节选交给无工具的 Codex。常规电脑模式下由模型规划的其他任务遵循发送范围提示，所需页面和工具结果可能交给 Codex。
- 只沿用当前对话紧邻上一轮的结果。切换岗位、会话、标签页，重新加载同一网址，人工接管，或结果标题及地址变化，都可能使原序号失效。先说「重新读取当前页面」再选择，或者重新搜索。
- 接管会撤销之前的操作权限。交还时重新读取画面。如果你已打开完整地址一致的指定网页，管家可直接读回标题和正文。其余未完成步骤暂停，不会自动重放点击、写入或摘要。停止和销毁会取消后续动作，已经完成的文件写入和已发出的网络请求无法撤回。
- 缺少标题或链接、跳转异常、验证页或超出允许范围时，回复会提示核对。管家不会自行切换搜索引擎或重复提交查询。会议参会与声音授权由会议入口处理。

## 实现与参考

同一工作区还会安装工单路由。[Playwright 对 Request.frame 的说明](https://playwright.dev/docs/api/class-request#request-frame)指出新页面的导航请求可能早于框架创建。工单路由先区分导航与资源请求，外站导航依旧交给公开网络校验。点击已核对的搜索结果后，管家在有界时间内等页面载入，核对实际目标，不重复点击。对应回归覆盖工单与新标签同时启用，以及首个文档响应延迟。

| 参考机制 | Nexus 实现 |
| --- | --- |
| [Orca 在读取前后核对标签页](https://github.com/stablyai/orca/blob/ca1d259f3eed164b35690ec631a79cc3f8426871/src/main/orcad/browser-providers/chromium/external-chromium-snapshot-fallback.ts#L123-L165)，MIT | [DeskBrowser](../server/agent/browser.ts) 在原有快照校验之外区分页面版本与临时控件编号。序号绑定到真实可见标题和锚点，操作前复查标题、地址与顺序。 |
| [Playwright 对过期页面引用的处理](https://github.com/microsoft/playwright/blob/e37c0154b5ba3016ff215a628dd05238c6c993e7/packages/playwright-core/src/tools/backend/tab.ts#L680-L699)，Apache-2.0 | 复用项目已有 Playwright 依赖。新一轮只接受重新观察后的控件编号，页面文字无法提供任意选择器。 |
| [Stagehand 先观察再选择](https://github.com/browserbase/stagehand/blob/5ef2e6f9e0c6c75802906b54dc4941282f53a3ef/packages/sdk-ts/examples/observe.ts#L19-L27)，MIT | [入口解析](../shared/web-intent.ts) 只接受完整、按序、可预览的指令。[本机流程](../server/agent/local-web.ts) 分别检查查询、列表和目标页。没有可验证候选就停止。 |
| [nanoMuse 接管后读回页面](https://github.com/nano-muse/nanoMuse/blob/4c702503dbd14f5b09d0f62dce9387175c6b3f98/nanomuse/tools/browser.py#L592-L626)，GPL-3.0-or-later | 参考交互思路，使用 [Workspace](../server/agent/workspace.ts) 自有控制权版本和取消信号。没有引入 nanoMuse 源码或依赖。 |
| [Browser Use 任务预算与完成检查](https://github.com/browser-use/browser-use/blob/9eee74e3a830a59669f2e5a0cb1212a02389196d/browser_use/agent/loop.py#L145-L178)，MIT | 搜索只发送一次，普通网页检索首屏缺结果时最多再滚动两次。点击只发一次，后续只读新页面。缺少可核对的证据时保留上一步依据。 |

## 验收

以下命令在仓库根目录运行。离线用例使用临时数据库、真实隔离 Chromium、本地网页和测试 CLI，不使用个人账号。

```sh
node --test --test-concurrency=1 test/web-intent.test.ts test/local-web*.test.ts
node test/workspace-ui.mjs
node test/chat-ui.mjs
```

macOS 或 Linux 可另外运行联网检查。该脚本会创建一次性工作区，访问 B 站和 example.com，搜索公开词「机械臂」。无需运行主服务，不会调用模型或使用个人浏览器。线上结果和站点访问策略可能变化，被拦截会报告失败。

```sh
node test/local-web-live.mjs --live
```
