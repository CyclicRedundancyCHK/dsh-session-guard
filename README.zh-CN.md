# DSH Session Guard

**非官方插件和离线工具，我独立维护。** [English](README.md) · [下载 v1.0.0](https://github.com/CyclicRedundancyCHK/dsh-session-guard/releases/tag/v1.0.0) · [测试记录](VALIDATION.md)

我在 [#12708](https://github.com/deepseek-ai/deepseek-harness/discussions/12708) 和 [#12641](https://github.com/deepseek-ai/deepseek-harness/discussions/12641) 看到有人一打开旧会话，整个宿主就退出了。想继续手头的活，最急的是能找回上次做到哪儿。

我做了两个可以分开用的东西。

- **旧会话已经打不开了**，先用单文件脚本把最近几轮取出来。不用启动 DSH，不用密钥。
- **想让其他会话还能用**，在 Web 或 headless 配置中启用插件。它在完整回放前检查日志体积和事件数，超限时只拒绝这次打开。

## 先取回最近几轮

从[发布页](https://github.com/CyclicRedundancyCHK/dsh-session-guard/releases/tag/v1.0.0)下载 `rescue.mjs`。用 Node.js 24.24.0 运行，脚本本身不需要装依赖。请先关闭正在写日志的程序，保留原件，在本地副本上操作。下面的路径都要换成你自己的。

```sh
node rescue.mjs list "./sessions"
node rescue.mjs inspect "./副本/session.v4.jsonl.zstd"
node rescue.mjs handoff "./副本/session.v4.jsonl.zstd" --last 3 --out "./交接.md"
```

- `list` 只读文件信息，按磁盘大小排序。默认配置的会话目录是 DSH 主目录下的 `sessions`。输出有本机路径，请留在本地。
- `inspect` 逐条读取，显示磁盘字节数、解压字节数、事件数、轮数、Timeline 请求记录占用的字节数和当前进程峰值常驻内存，不显示消息正文。
- `handoff` 生成新的 Markdown 文件。每轮保留直接用户输入、最后一段可见答复、状态和工具调用次数。`--last` 可选 1 到 12，默认 3。需要旧的压缩摘要时再加 `--summary`，它可能和末尾消息有重复。

**先打开文件检查，再把需要的部分带到新会话里。** 我会删掉没必要的路径和敏感信息，补一句下一步要做什么。正在执行的工具、授权、附件和后台任务都不会转移。长消息只留首尾，未完成的回答也可能被取出。遇到密钥格式会尝试遮盖，无法识别所有秘密。脚本不会自动发送这些内容。

只支持 v4 的 JSONL 和 Zstandard 日志。脚本从头扫到尾，保留的文本有上限。单条 JSON 记录超过 8 MiB、校验失败、尾部残缺、序号有缺口或文件正在变化时，脚本会报错。请保留原件，不要截断文件或手动改序号。

## 给 DSH 加上打开前检查

我在 DSH 0.3.0-rc.1 的 Web 和 headless，以及 0.2.2-rc.5 的 headless 跑过。下面用默认 JSONL 配置的 Web 举例。桌面客户端没有做过实机验证。使用 SQLite 或自定义存储的用户请跳过这一节。

下载发布页中的 `dsh-session-guard-1.0.0.tgz` 和 `enable.yml`，核对 `SHA256SUMS`。先检查原配置。若修改过存储位置，务必把补丁中的 `root`、`compression` 和并发设置对齐。指向新目录可能让原会话看起来全部消失。配置输出可能含隐私，请勿公开。

```sh
dsh --profile web --dump-config
dsh plugin --profile web add ./dsh-session-guard-1.0.0.tgz
dsh --profile web --patch ./enable.yml --dump-config
dsh --profile web --patch ./enable.yml
```

安装后默认仍使用原服务。带补丁时，原来的 `session-persistence-jsonl` 应为停用，`session-guard` 应为启用。若启动日志提示插件没有激活，请退出并撤掉补丁。要在 headless 下用，把上面的 `web` 改成 `headless`，正常启动时再加任务参数。两个配置需分别安装。

我用 1 GiB 以上的合成会话试过。点击它后，Web 显示超限，切到左边另一个会话还能看历史。

![Web 拒绝加载超出解压预算的测试会话](docs/guard-web.png)

默认上限是磁盘 64 MiB、解压 192 MiB、60,000 条事件。任意一项超限就停止。这些是可调的经验值，无法保证某个堆大小一定够用。压缩率高时文件很小，单看磁盘容易漏掉。我测试的一份日志在磁盘上只有约 1.2 MB，解压超过 1 GiB。

代价是打开正常日志前要多扫一遍。插件保留原后端的读写和锁管理，不清理缓存、不删除会话，也管不到已经打开的会话继续膨胀、多个会话的累计内存或前端渲染占用。超限的原会话仍不能完整打开。需要用到里面的内容时，先用上面的离线脚本。

下次去掉 `--patch ./enable.yml` 即可恢复原服务。如果手动合并过覆盖项，要先撤销两项改动，再卸载。

```sh
dsh plugin --profile web remove dsh-session-guard
```
