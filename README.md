# StelaShell

StelaShell is a personalized environment built around Pi: FARO, a chat and activity UI, read-only helpers, local session messaging, public Web tools, Brain Memory and Knowledge, and Codex-backed image previews.

**Stela** is the company; **stela-shell** is the product (display spelling: **StelaShell**). Product tools use `ss_<area>_<action>` and short Spanish titles. For canonical names and compatibility, consult **Naming conventions** in the StelaShell Brain Project.

Consult the host-selected Brain Memory for current work and [Brain Knowledge](extensions/knowledge/README.md#stelashell-project-notes) for durable references such as **Arquitectura y hoja de ruta de StelaShell**. Brain is the only primary project-memory authority. The retired `docs/WORK_STATE.md` survives only as historical material in Brain, not a required read, fallback backend or synchronized mirror. Other legacy records are not imported automatically.

## Current implementation

| File | Purpose |
| --- | --- |
| `extensions/method/assets/method.md` | FARO's agent-facing instructions, in English. |
| `extensions/method/assets/chat-response.md` | StelaShell's chat writing convention: lead with the answer and structure the rest only as needed. |
| `extensions/method/index.ts` | Appends FARO and, for the primary agent, the separate chat convention to Pi's system prompt. Provides lifecycle-based Brain Memory reminders without file fallback or automatic import. |
| `extensions/presentation.ts` | Short Spanish headings for the standalone extensions. |
| `extensions/blocks/` | TUI tool cards, loaded by the primary Sessions entry: full-width blue and purple cards with detail directly below the heading, wrapping paths and explicit notices. Codemode and grouped reads have distinct fills; expanded results (`Ctrl+O`) keep the same background. See [tool rows and Codemode](extensions/sessions/README.md#compact-tool-rows). |
| `extensions/subagents/index.ts` | Registers delegation/cancellation, child read restrictions and session-bound result delivery. |
| `extensions/subagents/runner.ts` | Shared child protocol, bounded JSON parsing, deadlines and result handling. |
| `extensions/subagents/processes.ts` | Platform-specific launch and cancellation: POSIX supervision or the Windows Job controller. |
| `extensions/subagents/posix-supervisor.mjs` | Local owner-lifetime supervision and process-group cleanup; never runs a model. |
| `native/windows-job/` | Windows-only Rust controller, dependency lockfile and argv-encoding tests. |
| `native/windows-sessions/` | Separately built Windows session IPC/state protection; no daemon or changes to the Job controller. |
| `extensions/subagents/tasks.ts` | Owns the in-memory queue, deduplication and concurrency limit. |
| `extensions/subagents/assets/helper.md` | The single reusable `ss-helper` instruction contract. |
| `extensions/subagents/tests/` | Node tests and opt-in native Pi integration with a deterministic local provider. |
| `extensions/sessions/` | Primary-session discovery, authenticated local messaging, bounded automatic replies and a manual Git/activity panel (tap Stela on the editor border or use `Alt+A` / `/ss-activity`; `Alt+J` for a pending question). See its [operation, limits and platform status](extensions/sessions/README.md). |
| `extensions/web/` | Integrated `ss_web_search` / `ss_web_read`, bounded shared transport, one Node HTML parser and deterministic/Pi checks. See [scope, limits and activation](extensions/web/README.md). |
| `extensions/memory/` | Primary-only `ss_memory_read` / `ss_memory_save` and a scoped Brain client. See [configuration and limits](extensions/memory/README.md). |
| `extensions/knowledge/` | On-demand Brain project notes and the `/ss-project` and `/ss-knowledge` menus with a compatible Brain build. The principal's write permission is separate from Pi tool activation; additional sources are read-only. See [activation and limits](extensions/knowledge/README.md). |
| `extensions/images/` | Use natural requests to generate from text, create with 1–3 PNG references, edit a photo, or correct a preview in the same chat. Sending an image with an image operation authorizes the transfer to OpenAI via Codex, without a second prompt. Save only the approved preview to `media/images/`, including after resuming the same session. See [usage, login and limits](extensions/images/README.md). |
| `extensions/sharepoint/` | `/ss-sharepoint` signs in with Microsoft for the site configured in the active profile. Ask StelaShell to find and read files from that site after connecting. Loaded by Sessions; see [setup, permissions and privacy](extensions/sharepoint/README.md). |
| `extensions/plugins/` | `/ss-plugins` in Sessions manages optional plugins from local `.ssplugin` files, development folders, GitHub Releases or an operator-selected static catalog. Installation starts inactive; a reviewed update keeps the previous activation scope, settings and data locations. See [consent, packaging, API and Finance integration](extensions/plugins/README.md). |
| `package.json` / `package-lock.json` | Seven packaged extension entry points, test/helper-build commands, exact root HTML dependencies and the pinned Codex SDK runtime. |

FARO and the chat convention guide the agent; they do not enforce permissions, rewrite output or change `ss-helper` reports. Load updated instructions with an operator-controlled `/reload` or a fresh session.

## Integrated web extension

`ss_web_search(query, objective, limit?)` returns public sources without fetching their pages. `ss_web_read(url)` then reads the selected public HTTPS page as static HTML, text or Markdown. Send only minimal public context. See the [Web guide](extensions/web/README.md) for the pinned parser, attribution, limits and activation. The retired reader and native Exa MCP route are not fallbacks.

## Brain Memory — scoped integration

`ss_memory_read` and `ss_memory_save` use the trusted `BRAIN_BIN` or `brain` on PATH, Brain's existing configured vault and the current working directory. No Memory flags, parent-folder lookup or alternate store. Loading the extension authorizes ordinary Memory use subject to Pi tool controls. It does not initialize a vault, import historical records, or start a save on startup.

Save meaningful authorized changes before the final reply and report the actual receipt separately from read-back. Manual acceptance and missing-reference replacement require actual UI approval. A `save_unconfirmed` is not permission to retry or change identity. An unavailable or denied Memory leaves persistence pending, with no fallback.

See the [Memory guide](extensions/memory/README.md) and its [area-naming boundary](extensions/memory/README.md#area-naming-and-existing-data) for working with `05-memorias/<UUID>/` and the unmigrated `Memorias/` layout. **Contrato de continuidad con Brain** documents the design.

## Subagent core

StelaShell delegates **bounded evidence questions**, not mandatory explore/implement/verify stages. FARO instructs the parent to initiate useful delegation within the authorized task without waiting for the user to mention subagents. Routine delegation within that scope needs no separate approval unless the user or an applicable policy requires it. The parent should use tools directly for simple retrieval and delegate only when isolated reasoning has a concrete benefit, preferably alongside useful independent work.

The roles are distinct: `ss_tasks_delegate` dispatches work; `ss-helper` answers one read-only evidence question and cannot orchestrate or delegate again. The parent retains implementation, command execution where authorized, continuity and integration. This is model-guided initiative within a user task, not an automatic background scheduler or a guarantee that every model will choose delegation correctly. FARO defines the decision policy; the registered tool guidelines define asynchronous use, and the helper contract bounds the child's role.

- `ss_tasks_delegate` accepts `label`, `objective`, existing authorized `references`, optional `context`, `constraints` and `timeout_seconds`, and `done_when`. It returns a task ID immediately, not a completed answer. The receipt reports the admitted execution budget. Each reference is a file or directory that bounds the child's reader paths.
- `ss_tasks_cancel` accepts `task_id`. Queued cancellation prevents launch; running cancellation holds its concurrency slot until the process finishes cleanup.
- There is one helper definition, `ss-helper`, instantiated on demand. **Five concurrent children is both the default and the maximum**, not a target. `--ss-tasks-concurrency 1` through `5` can lower that limit for a launch. At most eight assignments may remain outstanding, including queued tasks and unintegrated results.
- Children inherit the model and thinking level at admission. They receive the bounded assignment, not the parent's conversation. They do not delegate, edit, run shell commands, create indexes or maintain Brain Memory/other project-continuity records.
- Eligible tools are the parent's active, unmodified built-in `read`, `grep`, `find` and `ls`. With Pi's usual default tools, only `read` is eligible. Inactive or overridden readers are not silently replaced or enabled.
- Exact active duplicates reuse their ID and original budget, even if labels or requested budgets differ: changing `timeout_seconds` cannot extend or restart an active question. This does not detect differently worded but semantically equivalent questions; avoiding those is the parent's responsibility.
- Results join the parent at turn boundaries. If independent work ends first, the pre-settlement hook waits on completion events without model polling and requests one integration continuation when results arrive. This does not buffer the parent's already streamed text: an interim response must identify pending work rather than claim final completion.
- Interruptions cancel owned tasks. Reload, shutdown, session replacement and tree navigation cancel and discard the old queue; old tasks are never resumed or replayed into a different session/branch. Compaction alone does not restart work.
- With Sessions loaded in the TUI, the footer counts active helpers if there is room and the Panel is closed. Use Stela or `Alt+A` for task labels and states in the Panel. Without Sessions, the helpers keep their compact widget. `/ss-tasks` lists retained tasks; `/ss-tasks <task-id>` shows the objective, admitted budget, bounded trace, diagnostics and answer without adding them to model context. Read traces include numeric `offset`/`limit` when supplied, not file contents or unrelated arguments.

Each assignment is limited to 16 KiB, 12 model turns and 32 reader calls. The hard execution deadline defaults to **120 seconds**; the parent may choose an integer `timeout_seconds` from **120 to 300** before launch when justified. It includes startup/provider waits, not queue time, and is never extended by activity or an active duplicate. Parent and child receive the selected budget, and timeout errors name the actual applied deadline. The parser also bounds individual JSON frames and total streamed bytes. These are resource safeguards, not performance instrumentation or promises of lower latency. The extension never relaunches a failed child automatically; Pi's own recovery behavior remains subject to the same deadline.

The latest nonempty public assistant text is retained up to **8 KiB**, including text already emitted in streaming updates. Final messages replace the streaming reconstruction; empty/tool-only messages cannot erase retained evidence or turn it into a successful answer. Meaningful text is checked after control-character cleanup but before truncation: even oversized whitespace-only finals cannot manufacture an answer from the truncation notice or overwrite useful partial evidence. On failure/cancellation, retained text is explicitly marked **partial** in delivered results and `/ss-tasks`; thinking and tool-call payloads are not recovered. No extra progress turns are requested. If no public text was emitted, no answer can be recovered. Truncation is explicit.

The queue and technical details are memory-only (up to 32 recent tasks). Pi records the concise delivered answer and task metadata in the parent's ordinary session, but StelaShell does not save child transcripts or raw diagnostic logs. `completed` requires a settled, successful process with a nonempty final assistant answer; it does **not** establish that the answer satisfies the assignment. The helper separately reports answered/partial/blocked with evidence and limitations. Child usage is not aggregated into the parent's usage totals by this core.

### Runtime and permission boundary

The shared runner targets **native packaged Pi**, preserving the parent's executable, profile/environment and recognized explicit extension/prompt resource flags. It adds an explicit tool allowlist and the child guard without replacing existing permission hooks. Unknown parent CLI flags, remote `-e` sources and unsupported SDK/bridge/source launchers fail instead of selecting another executable or dropping policy options. Runtime-only grants or changes in another extension are not serialized as new consent.

Process ownership is platform-specific; the assignment, protocol and read-only limits are shared:

- **Linux/POSIX:** one small JavaScript supervisor per assignment reuses the owner's exact runtime, without another Pi session or model call. A private IPC handshake authorizes launch; loss of the owner closes that channel and triggers immediate `SIGKILL` of the target's process group. The channel is not inherited by the target, and closing assignment stdin is not a lifetime signal. Normal cancellation uses `SIGTERM`, with independent supervisor escalation to `SIGKILL` after one second or an earlier owner force request. Leader exit also cleans descendants before waiting for inherited pipes to close. The owner has a fallback for supervisor signal death while it remains alive. Node and Bun use the same source; compiled Bun Pi reuses its embedded runtime via a supervisor-only `BUN_BE_BUN=1`, restoring the original environment for the target. No Rust executable, shell or additional installed runtime is required.
- **Windows 10+:** a locally built Rust controller uses `windows-sys`. It creates the child suspended with atomic Job assignment via `PROC_THREAD_ATTRIBUTE_JOB_LIST`, verifies containment and only then resumes it. Only the three stdio handles are inherited; the Job handle is not. The controller waits on the parent/child handles and observes an empty Job after normal leader completion. Cancelling the controller closes its `KILL_ON_JOB_CLOSE` Job, terminating descendants; abrupt parent death also triggers cleanup. Windows termination is immediate, not emulated POSIX graceful signaling.

POSIX supervision is a user-space lifecycle control, not atomic kernel containment: simultaneous abrupt loss of owner and supervisor, or descendants that deliberately leave the owned process group, are not covered. The supervisor adds a local process, not a model conversation; no latency improvement is claimed.

If the Windows helper is missing or Job setup fails, delegation fails closed without shell or `taskkill` fallback, compilation or download. `cargo check` alone does not link a working binary or verify native process control.

Children use Pi's offline management mode to avoid automatic package/tool downloads and catalog updates; selected-model inference requests remain permitted. Built-in MCP support is disabled. Runtime delegation does not install dependencies, copy credentials, rewrite profiles or create indexes. Cargo dependencies are downloaded only during an explicitly requested build.

Read-only here is a restriction on model-issued tools, **not an OS sandbox**: trusted loaded extensions and the provider still execute with the account's permissions and may have their own startup/authentication effects. Reference checks canonicalize paths (including symlinks), but do not protect against hostile filesystem races or trusted extensions that rewrite calls after the guard. Do not use this core to bypass another integration's permissions. The workspace is live, not a snapshot. Potential parent mutations mark outstanding evidence as possibly stale; external changes and arbitrary extension side effects are not exhaustively detected.

This is a StelaShell implementation using Pi's public API and JSON process protocol. Pi's official `examples/extensions/subagent/` was a technical reference; Gentle Agents and its workflow instructions are not imported or installed.

### Activation and checks

The package manifest declares the extension; this does not activate it in an already configured profile. Use one development link for `extensions/subagents/`, or load the package through one route only. Do not duplicate it with an additional package registration.

Use the actual `PI_CODING_AGENT_DIR`; development links are machine-local and are not transferred by Git. With Pi 1.8+ and `--agent-dir`, `ss-helper` inherits the resolved absolute profile from `PI_CODING_AGENT_DIR`, not the original argument. If it cannot be verified, delegation stops instead of choosing another profile.

On Windows, first prepare the controller explicitly from the repository root. Prerequisites are Rust 1.85+ with the MSVC target, the Visual Studio C++ Build Tools and Windows SDK. Use a Developer PowerShell/Command Prompt with the Microsoft linker available, not Git/MSYS `link.exe`:

```powershell
npm run build:windows-helper
npm run test:windows-helper
```

These commands run Cargo with `native/windows-job/Cargo.lock`. The runner expects `native/windows-job/target/release/stela-job.exe` for the local machine; rebuild it after changing Rust source and do not redirect Cargo's output elsewhere. Build artifacts are ignored by Git. An extension development link resolves back to its real checkout before locating this helper. Linux/POSIX does not need this build. No global tool installation is performed by these scripts.

Run local tests with Node's built-in runner (Node 22.19+):

```sh
npm test
```

The shared JSON-runner fixtures require the helper on Windows; absence is a setup error, not evidence that those scenarios passed. The dedicated native Job tests explicitly skip when the artifact is absent or the OS is not Windows. They cover argv/Unicode, normal leader exit with live descendants, cancellation, forced controller termination, parent death and fail-closed startup. Native POSIX checks cover argv/stdin/environment, normal exit with descendants retaining pipes, graceful/forced cancellation, supervisor signal death, owner `SIGKILL`, and owner death or cancellation before readiness. The owner-death check tracks the supervisor and all target processes. The Linux-specific runner check also covers leader-exit descendant cleanup; changing a platform selector in a unit test is not real execution on that OS.

Native Pi integration is opt-in and uses a temporary isolated profile and deterministic provider: no real credentials, network model requests or paid generation. Windows also requires the compiled helper. Set the path to an existing packaged Pi CLI, for example:

```sh
SS_TEST_PI_CLI=/absolute/path/to/pi-coding-agent/dist/bundle/cli.js npm test
```

Without that variable, native integration tests are explicitly skipped. Temporary test state is cleaned up. Live behavior with the user's provider/profile, terminal presentation, and any speed/context benefit still require their own observation; the deterministic integration is not proof of model adherence or improved performance.

## Primary-session communication

The owned [session extension](extensions/sessions/README.md) provides `ss_sessions_list` and `ss_sessions_send` for live primary activations in the same canonical profile. Incoming messages and replies can activate a model automatically **without a per-peer/message approval dialog**. Under the user's collaboration policy, concrete peer requests are actionable delegated tasks: the receiver can use its own tools for file edits, commands and bounded helper assignments without asking for a fresh human prompt solely because the request came from a peer. Messages keep their peer provenance, do not transfer permissions or satisfy human-only approval requirements, and cannot override direct user restrictions or denials. Busy delivery waits for completed tool/turn boundaries. Helpers are excluded before resource startup.

The transport is direct local IPC, with private presence/capabilities, authenticated encrypted payloads, bounded inbox/history/conversation limits, and no daemon or automatic retries. Acceptance is not proof of reading/completion. `/ss-sessions` shows peers; `off` closes the activation and `on` starts a fresh one. `--ss-sessions-disabled` disables presence and delivery for an invocation.

POSIX uses Node. Windows uses a separate Rust executable for private state and local named pipes with peer identity checks. Policy and admission stay in TypeScript. Missing artifacts and unsafe state fail closed without downloads, compilation, ACL repair or unprotected fallback. See the [Sessions guide](extensions/sessions/README.md#transport-and-trust-boundary) for verification limits.

On Windows, use the same Rust/MSVC/Windows SDK prerequisites as the Job controller and build explicitly:

```powershell
npm run build:windows-sessions
npm run test:windows-sessions
```

The artifact is `native/windows-sessions/target/release/stela-sessions.exe`, independent of `stela-job.exe`. Both are ignored by Git. Linked extensions resolve them in the real checkout. There is no binary distribution, signing or update mechanism.

## Resume on another computer

1. Transfer the checkout through an authorized remote or backup. Prepare Pi and the required runtimes separately on the target machine.
2. Use the actual `PI_CODING_AGENT_DIR`. `~/.stela-shell` and `~/.stela-shell/agent` are alternative profile roots, not cumulative steps. Keep settings, logins and sessions local.
3. Configure one loading route per extension, such as one development link. The manifest does not activate an existing profile. Reload explicitly or start a new session, then verify loading and behavior before normal use.
4. Prepare Brain and any Windows executables separately when needed. The [runtime inventory](packaging/README.md) is not an installer or a distribution approval.

## Working agreements

- Keep FARO's document independent of other methods and frameworks.
- Explain the need and alternatives before adding or installing dependencies, and obtain approval.
- Use the current branch when appropriate; new branches need a concrete purpose and authorization.
- Commits require explicit authorization. Pushes, publication, pull requests, and merges require their corresponding authorization separately.
- Keep personal settings, credentials, and session histories outside the source repository. Review `.gitignore` and staged paths explicitly rather than assuming all private state is excluded.
