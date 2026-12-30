# 让管家在本机听会

在本机工作区的会议页，先取得与会者同意，再允许本场在内存中生成纪要，选择听会入口。可从本机 LiveKit 会议室、会议标签页、[Mac 会议应用](meeting-mac-audio.md)、现场麦克风或已有录音生成中文转写。混合音轨不推断谁在说话。独立入会时，姓名来自会议提供的独立音轨信息。

**需要离线处理时，请使用听会入口。** 下方手工整理区的「浏览器听写（可能联网）」使用浏览器识别服务，浏览器可能联网。模型未装好时，本机听会会提示处理方法，不会自行切换到浏览器识别或云服务。另行使用外部模型整理转写文本前，请核实本场授权。

## 安装与自检

在项目根目录运行。推荐 Mac 使用整段识别和中文标点。需要 Node.js 24.2 以上、npm、curl 和支持 bzip2 的 tar。

```sh
node scripts/meeting-speech.mjs install --accurate --punctuation
node scripts/meeting-speech.mjs check
```

| 想做什么 | 运行方式 |
| --- | --- |
| 尽量少下载，先试普通话 | `node scripts/meeting-speech.mjs install` |
| 已装轻量版，换成整段识别 | `node scripts/meeting-speech.mjs install --accurate` |
| 增加断句 | `node scripts/meeting-speech.mjs install --punctuation` |
| 官方下载地址连接超时 | 在安装命令后加 `--mirror`，允许使用 hf-mirror.com 和 gh-proxy.com 下载公开模型。npm 包仍来自 registry.npmjs.org |
| 离线检查现有安装 | `node scripts/meeting-speech.mjs check`。只解码预置的公开普通话样音和静音，不开麦克风 |

程序启动和听会均不会自动下载模型。依赖和模型放在 `.local/meeting-asr/`，独立于项目根目录的 npm 依赖。拷贝到同系统、同架构的离线机器后请再次运行自检。安装前已有整段模型时优先复用，运行基础安装不会覆盖它。要切回轻量版，先将 `models/accurate.int8.onnx` 移到备份目录，再运行基础安装。移出 `models/punct.int8.onnx` 可关闭标点恢复。

## 网页会议怎样同时听到两边

1. 在桌面 Chrome 的另一个标签页进入会议。回到 Nexus，选「共享会议声音」并邀请管家。默认只听会议网页播放的声音，通常不含你自己的发言。
2. 如果也要收录本地声音，勾选「同时收录我的麦克风」。**会议网页上的静音键不会关闭 Nexus 的麦克风。** 它也可能收进旁人的谈话。先取得同意，戴好耳机再开始，外放可能造成回声和重复转写。
3. 确认处理声音的许可，点「选择会议标签页」，选中会议页并勾选「共享标签页音频」。浏览器返回有效的会议标签页和音轨后，Nexus 才按需申请麦克风。如果麦克风不可用或未获授权，本次共享也会停止。想只听会议页时，重新确认后再选一次即可。
4. 两个电平表分别显示标签页和麦克风的声音。两路独立分段、转写，按接收顺序显示来源和起始时间。即使两人同时讲话，也不根据音轨猜人名。建议核对重叠发言、回声和引用顺序，再把内容用于跟进。
5. 点「停止收录麦克风」可单独关闭 Nexus 的麦克风并继续听会议页。重新打开麦克风需要停止当前采集，重新勾选和授权。麦克风选择不会带入下一次采集。

点「停止采集」或「结束并生成纪要」时，浏览器会断开音源，等待最后两段转写处理完成。共享被终止或任一设备意外断开时，两路都会停止，按正常收尾处理。撤销本场授权、切换工作区、离开页面或收到断网通知时，会停止采集并丢弃尚未送出的音频。已处理文字按本场授权管理。**离开外部会议后如果网页仍在共享，务必在 Nexus 停止采集。** 系统无法仅凭安静判断会议是否已经结束。

## Mac 客户端怎样同时听到两边

在「Mac 应用」里选好腾讯会议、飞书或 Zoom，按需勾选「同时收录我的麦克风（可选）」。默认只听应用。应用听会开始后，浏览器才按需申请麦克风。拒绝或断开麦克风时，页面会提示并继续听应用。**会议客户端的静音键不会关闭 Nexus 的麦克风。** 要单独关麦，请点「停止收录麦克风」。

应用持续提供静音数据时，浮窗会提示「暂无声音」，远端恢复讲话后会继续转写。点「暂停收音」会等两路收尾，之后可点「继续收音」并在 Mac 确认原应用。点「停止并保留尾段」可收尾后清除音源选择。点「立即停止并丢弃尾段」会丢弃未提交的尾段。授权步骤和异常处理见 [Mac 会议应用听会](meeting-mac-audio.md)。

## 确认标签页或麦克风是否收到声音

开始后请看每个音源下方的状态。**「已接入」表示浏览器给出了音轨。看到「收到声音」才说明这一路有明显的音量变化。** 它可能是人声，也可能是环境声。识别结果请看「转写记录」。

| 看到的状态 | 处理方法 |
| --- | --- |
| 等候声音、尚未收到声音 | 最初 12 秒先等候。若已经有人发言，检查是否选中了播放会议声音的标签页、是否勾选共享音频。现场听会请检查浏览器默认输入和系统输入音量 |
| 音量偏低 | 让发言人靠近麦克风，或检查音源输出。另一条音轨正常也不能证明这一路正常 |
| 当前安静 | 此前收到过声音。正常停顿不会报错或停止听会。安静满一分钟后只补充一条检查建议 |
| 音轨暂不可用 | 浏览器报告音轨被暂停或禁用。检查静音键、输入设备和共享状态。浏览器不一定能报告物理静音开关 |
| 未收到音频数据 | 浏览器处理器连续 12 秒未交付音频帧。若正在发言，请停止采集，再授权并重选音源 |
| 浏览器暂停了音频处理 | 点「恢复音频处理」。若仍无法恢复，请停止并重选，随后核对中断期间的原话 |
| 选错了会议页 | 立即点「选错标签页，立即停止」。两路一起关闭，未提交的声音丢弃。已提交的片段仍可能进入本场记录，如有误收请撤销本场授权后重新邀请 |

Nexus 只校验浏览器返回的来源类型。它不会读取会议画面来判断你选中了哪个会议。在浏览器拒绝访问时，先检查网站权限和系统权限，每次重新选择都需要确认。断网时音轨会立即关闭，重新连接工作区后仍需手动授权。

## 导入录音

选「转写录音」并确认本场许可。录音在浏览器本机离线解码，导入不申请麦克风或屏幕共享。解码完成后可查看已处理时长、总时长和进度。取消会保留已经转写的片段，核对后再决定是否需要重新开场，避免重复导入。

每份录音最长 60 分钟、最大 100 MB。超出限制时，请先压缩或按时间切分，每段分场导入。常见 PCM WAV、M4A 和连续帧 MP3 会在解码前检查时长。遇到不认识的容器头、非标准帧或接近一小时的 MP3，仍以浏览器解码结果复核。空文件、损坏的录音、无声录音、音量过低和有声音却未能识别发言时，页面会分别给出提示。

## 使用时要核对什么

- 人名、数字、时间、否定词和改期。识别结果可以帮助找原话，自动断句也可能出错。标点模型只能插入中文标点，若修改已有文字、空格或在连续数字之间断开，保留未断句的原话。
- 共享会议网页时，选择包含发言的标签页并勾选共享标签页音频。系统麦克风不一定能录到耳机里的远端声音。录音或共享标签页中的混合人声无法自动归到特定岗位。
- 本机识别无需外网。收到浏览器断网通知时，当前采集会停止。远端会议、外部总结服务各自需要可用的连接和明确的授权。语音转写不授予执行、外发或跨岗披露权限。

## 性能和验证

在 Apple M5、24 GiB、Node.js 24.24 上，用 macOS Tingting 和 Eddy 两种合成中文声线回放 16 句会议内容，每句各读一次，共 132.2 秒。两款模型都启用本地断句。评估时去掉标点与空格，按字符计算替换、插入和删除。这里的结果仅用于比较这批合成音频，不推算嘈杂、远场或多人重叠会议的准确率。

| 中文模型 | 模型大小 | 逐字一致 | 字符编辑错误 | 32 段总耗时，含启动 |
| --- | ---: | ---: | ---: | ---: |
| 轻量 Zipformer Small | 26.3 MB | 14 / 32 | 105 / 566 | 2.18 秒 |
| 整段 Zipformer CTC | 62.7 MB | 23 / 32 | 28 / 566 | 2.39 秒 |

```sh
node --test test/meeting-speech.test.ts
node test/meeting-speech-mac.mjs
```

第一条覆盖队列、取消、异常、模型切换、字面保护和真实样音。未装模型时测试安装提示。第二条在 Mac 用本机合成语音复测已安装的模型，临时音频在结束后清除。需要完整对照时，先安装轻量版，再加装整段版和标点包。

另有一项[接近 60 分钟的录音回放](../test/meeting-long-recording.mjs)。在装好本机模型的 Mac 上，运行 `npm run meetings:verify` 完成隔离构建，随后执行下列命令。

```sh
NEXUS_UI_DIR=.local/meeting-verify-dist node test/meeting-long-recording.mjs
```

该测试用系统普通话语音生成 59 分 52 秒 M4A，重复短句，最后一段才宣布唯一决议。通过对话进入会议，自动检查 898 段是否齐全、末句是否进入纪要、导出的 UTF-8 TXT 是否与页面原文完全一致，以及未授权时是否生成了任务或调用了联网整理。使用临时目录和独立数据库，不开麦克风。这个测试用于验证长录音处理，不能推算真实会议的识别准确率。

在安装好本机模型的 Mac 上，可以单独复测录音导入和网页会议双路听会。Mac 应用与麦克风的双路回放见[应用听会验收范围](meeting-mac-audio.md#验收范围)。

```sh
npm run build
node --test test/meeting-audio.test.ts
node test/meeting-audio-browser.mjs --file-only
node test/meeting-speech-dual-browser.mjs
```

录音回放在禁用麦克风接口的页面中检查空文件、超限、损坏、静音、低音量和可正常识别的合成录音。双路测试启动隔离的本机工作区和 Chromium，用两个合成的浏览器音轨同时说中文，经过真实的 AudioWorklet、本机识别与纪要流程。它覆盖默认关闭、授权被拒、授权迟到、持续无声、处理器暂停和恢复、选错标签页、设备中断、单独关闭麦克风、撤销、断网重连和收尾。两项设备接口由测试源替代，不接触真实设备，也无法验证实物麦克风的回声消除效果。

## 运行与数据边界

本机浏览器将音频转为 16 kHz 单声道 PCM16LE。服务端按会话身份和本场许可接收每段 0.25 至 25 秒的音频。常驻 Node 子进程通过私有 IPC 接收数据，只加载权重一次，每段创建独立识别流。最多同时接收 8 段，逐段处理，排队与推理合计限时 15 秒。运行中的识别被取消或超时时，服务终止该子进程，下一段按需重启。空闲 60 秒后释放。零值静音返回空字符串。

语音模块不会把会议录音写到文件、控制台或远端 API。它在完成、取消和异常时清空自有的音频缓冲区。浏览器、运行时和系统可能暂存副本。转写文本、会后纪要与对外分享分别遵守[会议页授权规则](meeting-room.md)。

## 组件、来源和故障排查

| 组件 | 选择理由及依据 |
| --- | --- |
| [Addpipe 的网页采集示例](https://github.com/addpipe/getDisplayMedia-demo/blob/master/js/main.js) 和 [Recall.ai 的 Chrome 实现](https://github.com/recallai/Chrome-recording-transcription-extension/blob/main/src/offscreen.ts) | 参考两次独立授权和 Web Audio 接线。Nexus 为每条音轨创建独立处理器，区分来源，不合并录音。麦克风请求[回声消除](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation)，实际效果取决于浏览器和设备。显式 [stop()](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/stop) 不触发 ended 事件，因此也复查音轨状态 |
| [浏览器音轨开关](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/enabled)与[音频处理状态](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/state) | 分别检查输入是否可用、处理器是否在运行、是否收到了采样块。每块 100 毫秒，用连续两块达到分段音量阈值的信号确认已收到声音，避免单一瞬态声误导用户 |
| [music-metadata 解析 MPEG 音频帧的实现](https://github.com/Borewit/music-metadata/blob/master/lib/mpeg/MpegFrameHeader.ts) | 参考采样率、每帧采样数和填充位的换算。按帧累加 MP3 时长，兼容可变码率，无需发送文件给外部服务 |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 与 [Node 绑定](https://www.npmjs.com/package/sherpa-onnx-node/v/2.0.4) | Apache-2.0。用项目已有的 Node 环境运行，Mac arm64 原生包解压约 37 MB。参考[上游分段解码示例](https://github.com/k2-fsa/sherpa-onnx/blob/master/nodejs-addon-examples/test_asr_streaming_ctc.js) |
| [轻量中文权重与样音](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01/tree/main) 和 [整段中文权重](https://huggingface.co/csukuangfj/sherpa-onnx-zipformer-ctc-small-zh-int8-2025-07-16/tree/main) | 两张模型卡均标注 Apache-2.0，共用词表。自检使用上游[公开测试音频](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01/tree/main/test_wavs)中的 0.wav，核对[上游识别结果](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/online-ctc/zipformer-ctc-models.html) |
| [CT-Transformer 转换包](https://k2-fsa.github.io/sherpa/onnx/punctuation/pretrained_models.html) | [原模型卡](https://modelscope.cn/models/iic/punc_ct-transformer_zh-cn-common-vocab272727-pytorch/)标注 Apache-2.0。压缩包约 64.7 MB，解压后模型 75.5 MB，仅加载 ONNX 文件 |
| 备选方案 | [whisper.cpp](https://github.com/ggml-org/whisper.cpp) 适配 Apple 芯片，[MLX Whisper](https://pypi.org/project/mlx-whisper/) 需要额外 Python 环境，[SenseVoice](https://k2-fsa.github.io/sherpa/onnx/sense-voice/index.html) 支持粤语等多语种。这些备选方案未接入当前运行链路 |

模型文件、词表、样音及标点包都按预置大小和 SHA-256 校验。原生 npm 组件由独立锁文件固定版本与完整性，安装时禁用生命周期脚本。校验失败时保留原文件，请移出异常文件并重装。遇到原生组件不匹配，先将 `.local/meeting-asr/` 移到备份目录，再按目标机器架构重新安装。

如果下载不稳定，可以把已下载的公开资源放在 `.local/meeting-asr/downloads/` 后重试安装。轻量模型保留 `model.int8.onnx` 文件名，整段模型改名为 `accurate.int8.onnx`，词表和样音分别命名为 `tokens.txt` 和 `0.wav`。标点压缩包保持上游文件名 `sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8.tar.bz2`。安装器对缓存文件执行同样的校验，发现损坏会中止，避免覆盖已有模型。
