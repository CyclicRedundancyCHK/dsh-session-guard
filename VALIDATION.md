# What I tested

Windows x64, Node.js 24.24.0, pnpm 11.25.0. I used fresh DSH homes and synthetic data throughout. These are pressure tests, not measurements from a reporter's machine.

## Can the same file be too big to open and small enough to rescue?

I started a real DSH 0.3.0-rc.1 headless session, resumed it, and appended checksummed Zstandard frames with optional test events. Each carries 4,000 bytes of padding. One fixture repeats that padding. The other replaces 512 bytes per event with varying text. Both have 264,494 events including three real CLI turns, most of the bytes are test records. This exercises storage and memory pressure without publishing private conversations.

| Local run | Stored bytes | Decoded bytes | First default limit hit | Handoff process peak RSS |
| --- | ---: | ---: | --- | ---: |
| Repeated text | 1,203,395 | 1,086,854,453 | 192 MiB decoded | 63,720 KiB |
| Mixed text | 103,587,113 | 1,086,854,453 | 64 MiB on disk | 74,868 KiB |

The original backend read the 814-event control successfully. Opening and reading either large file through the unmodified backend in an isolated Node worker with a 96 MiB old-generation budget ended with `ERR_WORKER_OUT_OF_MEMORY`. This tests an intentionally small heap. It does not reproduce a specific Electron heap ceiling.

The guarded CLI refused a resume before the next model request. The standalone handoff process ran with `--max-old-space-size=96` and recovered the checkpoint from the final turn. The source log had the same SHA-256 before and after. RSS includes more than the JavaScript heap. Sizes vary slightly with paths, timestamps and compression. I also ran the repeated-text test on 0.2.2-rc.5 and checked normal resume, event and decoded byte cutoffs, transfer to a new session and removal.

## A fresh session and a model check

The repository test uses a loopback Messages fixture. A separate local run used a random checkpoint in the mixed fixture and passed the extracted last turn through stdin to a new DSH session. A local relay sent only the synthetic draft and a request for its checkpoint to the [DeepSeek Messages API](https://api-docs.deepseek.com/guides/anthropic_api/). The single `deepseek-flash` request returned HTTP 200 with the exact checkpoint, 103 input and 14 output tokens reported. No paths, DSH system context, full log or API key are in the fixture. This verifies one fact survived transfer. It does not establish that all project state can be reconstructed.

## Web

I loaded the [Web profile](docs/guard-web.png) in Chrome against an isolated local 0.3.0-rc.1 host. Clicking the oversized session displayed `DSH_SESSION_LIMIT` at 201,342,976 decoded bytes, one decoder chunk beyond 201,326,592. The neighboring session still opened and displayed its handoff and checkpoint reply. I verified the original log hash again. No packaged Desktop application or real user profile was involved.

## Reproduce

Use the [DSH JSONL source](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/session/session-persistence-jsonl/src/index.ts#L915-L936) for the full read path. From this repository, put pnpm on PATH and install a supported DSH release separately. Supply that installation's actual bin path.

```sh
npm ci --ignore-scripts
npm test
npm pack --ignore-scripts
node test/harness.js /path/to/node_modules/@deepseek-ai/dsh/lib/bin.js ./dsh-session-guard-1.0.0.tgz --stress
```

Omit `--stress` for a smaller smoke test. Add `--mixed` for the higher-entropy fixture. Add `--compare` to run the optional, resource-limited stock reader. Expect the worker to run out of heap with the large synthetic input. It never receives a path from a user profile. No model key is needed. CI runs the unit and loopback CLI tests. The browser and live model checks above are separate local runs.
