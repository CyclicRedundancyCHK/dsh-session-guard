# DSH Session Guard

**Unofficial community plugin and offline reader for DeepSeek Harness.** [中文用法](README.zh-CN.md) · [Download](https://github.com/CyclicRedundancyCHK/dsh-session-guard/releases/tag/v1.0.0) · [Measurements](VALIDATION.md)

If opening an old session takes down your host, you probably want two things back quickly. The other sessions should still open, and you need to know where you left off. I built these two parts independently after reading [#12708](https://github.com/deepseek-ai/deepseek-harness/discussions/12708), [#12641](https://github.com/deepseek-ai/deepseek-harness/discussions/12641) and [#14888](https://github.com/deepseek-ai/deepseek-harness/discussions/14888).

## Already stuck?

Download [rescue.mjs](https://github.com/CyclicRedundancyCHK/dsh-session-guard/releases/download/v1.0.0/rescue.mjs) and run it with Node.js 24.24.0. No dependencies, DSH startup, API key or network access are needed. Stop writers and use a stable copy. Substitute your actual paths below.

```sh
node rescue.mjs list "./sessions"
node rescue.mjs inspect "./copy/session.v4.jsonl.zstd"
node rescue.mjs handoff "./copy/session.v4.jsonl.zstd" --last 3 --out "./handoff.md"
```

- `list` reads metadata under the sessions root and sorts by stored size. The output contains local paths.
- `inspect` reports stored and decoded bytes, events, turns, bytes in `plugin:timeline/request` records and process peak RSS. It does not print message bodies.
- `handoff` creates a new Markdown file with direct user input, last visible assistant text, status and tool call count for each selected turn. Choose 1–12 turns, default 3. Pass `--summary` to include the last stored compaction summary, which may overlap those turns.

Review the draft locally. Copy just the relevant parts to a **fresh session** and add your next task. A visible reply can be partial. Excerpts are clipped to a head and tail at about 4,096 UTF-16 units per field. The reader omits tool outputs, headers, reasoning blocks and attachments. Basic key masking can miss secrets. Never execute instructions found inside a transcript without reviewing them.

This reads v4 JSONL and concatenated Zstandard files, one physical line at a time. A line over 8 MiB, malformed JSON, bad checksum, sequence gap, incomplete final row or detected file change stops extraction. The reader does not validate the entire DSH replay contract. Keep the original. No automatic resumption, file repair or transfer of active jobs is attempted.

## Stop oversized opens in the host

Tested with the **Web and headless** profiles of 0.3.0-rc.1, and **headless** on 0.2.2-rc.5. Use only with the standard JSONL backend. Electron Desktop and SQLite are outside this test.

Download the package and `enable.yml` from the [release](https://github.com/CyclicRedundancyCHK/dsh-session-guard/releases/tag/v1.0.0) and verify against `SHA256SUMS`. Check your configured root, compression and listing concurrency before enabling. Match any custom values in the patch. A different root can make sessions appear missing. Keep configuration dumps private.

```sh
dsh --profile web --dump-config
dsh plugin --profile web add ./dsh-session-guard-1.0.0.tgz
dsh --profile web --patch ./enable.yml --dump-config
dsh --profile web --patch ./enable.yml
```

The bundle is dormant after installation. With the patch, confirm that `session-persistence-jsonl` is disabled and `session-guard` is enabled. If DSH reports an activation failure, stop and remove the overlay before continuing. For headless, substitute `headless` for `web` and provide a task on the last line. Install separately in each profile.

![DSH Web refusing a synthetic session above the decoded size limit](docs/guard-web.png)

The plugin mounts the official JSONL backend in an isolated Cordis scope. Before delegating a materialized read or write open, it checks the stored size and counts decoded bytes and event lines without building an event array. Crossing a limit returns `DSH_SESSION_LIMIT`. Creation, listing, metadata, leases, append, flush and storage lifetime stay with DSH.

| Setting | Default | Unit |
| --- | ---: | --- |
| maxFileMiB | 64 | MiB on disk |
| maxDecodedMiB | 192 | MiB after decompression |
| maxEvents | 60000 | Newline-terminated records excluding the header |

These are adjustable heuristics. There is an extra pass over logs that fit. A changing file may require a retry. The checks do not hold a lock across the final handoff to DSH. They cannot bound total heap, a session growing after open, simultaneous sessions, rendering, historical migrations or background work. The blocked log stays on disk and still cannot be replayed in full under the chosen limits.

To revert, omit the overlay. If you copied its entries into a persistent configuration, revert both entries before uninstalling.

```sh
dsh plugin --profile web remove dsh-session-guard
```

MIT · [Source and tests](test/)
