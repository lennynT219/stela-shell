# Brain Memory integration

Local implementation: a primary-only Pi extension, ordinary `ss_memory_read` /
`ss_memory_save` tools, transient owned state, and the existing isolated Brain JSON
client. **Save and observe the actual result BEFORE the final user response**. No Pi fork, post-settlement tool replay, hidden summarizer or
separate finalization model turn.

Brain is StelaShell's only primary durable project memory. The retired `docs/WORK_STATE.md` survives only as historical material in Brain. This extension never automatically imports, deletes or synchronizes legacy records, installs Brain, configures a vault/profile or reloads Pi. If Brain or its tools are unavailable or denied, report memory unavailable or persistence pending and continue only independent authorized work. There is no fallback store.

The package declares the entry point; loading it authorizes ordinary Memory use. No Memory lookup or Brain
subprocess runs before owned interactive/RPC input or live authenticated PRIMARY
SS work committed by the receiver to the active branch. Arbitrary custom messages
and replayed history cannot initialize it. Helpers are excluded before
tools/hooks/resources. Source installation alone does not create profile links.

Use one loading route for `extensions/memory/` in the actual Pi profile. A development link does not load an already running session; the operator uses `/reload` or a fresh session.

## Area naming and existing data

Brain stores `Memoria.md` and `Historial.md` under `05-memorias/<UUID>/`. The former `Memorias/` layout is not migrated automatically. Do not treat `not_found` with a newer binary on that old binding as proof of absence, use `replace_missing`, move the folder in isolation or rewrite accepted history. A new compatibility trial uses a fresh working context and vault, without copying the old `.brain.toml`.

## Configuration and authority

**Loading the Memory extension is the operator's explicit authorization for
ordinary Memory reads/saves. There are no Memory CLI flags or legacy aliases.**
Normal Pi tool controls remain effective; removing/denying a tool is not bypassed.
Exceptional manual acceptance/missing-reference replacement still requires actual
host UI approval for the exact observed/proposed bytes.

The executable is nonblank `BRAIN_BIN`, otherwise `brain` from inherited PATH.
The vault comes from Brain's own existing configuration, set with
`brain config set-vault <path>`; SS neither parses TOML nor selects another vault.
The current working directory is both the working context and its internal
authorized boundary. There is no implicit parent/root search: opening a subfolder
selects that folder, not an automatically discovered enclosing project Memory.

For a separately installed/configured Brain, load this extension and start SS
normally. No repeated vault/boundary/write arguments are needed. An optional
environment override is simply:

```sh
export BRAIN_BIN=/absolute/path/to/brain
```

An executable selection is one absolute path or bare command name, not a shell
alias/argument string. Relative paths containing separators are rejected.
On Windows, drive-relative values such as `C:brain.exe` and root-relative values
such as `\tools\brain.exe` or `/tools/brain.exe` are also rejected: use a full
`C:\tools\brain.exe`/UNC `.exe` path or a bare name searched in PATH. Both
selection and direct resolution validate this rule without launching candidates.
A bad BRAIN_BIN selection does not fall back to another executable. Bare names
are located with metadata checks in PATH order once per owner, then pinned as an
absolute path for direct shell:false execution. PATH relative/empty components
follow cwd; an entirely absent/empty PATH is not guessed. Windows remains native
.exe-only. No candidate is executed as a probe. Missing commands report
**Memoria · Brain no encontrado**; no installer/build/download/repair is invoked.
The unchanged client still receives a minimal child environment without PATH or
BRAIN_BIN; its host explicitly opts into Brain's existing configured-vault mode.

SS freezes that child environment and checks current executable/environment
authority. On the first authorized read, a host guard lazily captures only metadata
of Brain's config pathname (HOME/.config/brain/config.toml on Unix,
USERPROFILE\\.config\\brain\\config.toml on Windows), including leaf/target identity,
size and modification/change timestamps. It never reads configuration contents.
Observed metadata changes permanently deny that owner; a new owner is needed
after intentional reconfiguration. Missing/invalid config remains unavailable
through Brain; SS does not initialize it or silently adopt a later-created file.

These are bounded change detectors, not atomic vault pinning, inode/hash locking
or an OS sandbox: temporary external edits, metadata collisions, ancestor/target
retargeting between checks and config-load races are not excluded. Effective
executable/environment input differences also deny access while different; that
equality gate alone is not permanent revocation. No per-operation PATH lookup,
whole-vault scan, capability probe, backend fallback or second store is introduced.
Models never choose executable, vault, cwd/boundary, UUID, baseline or approval.

Automatic lookup is a host-owned read authorized by extension loading and current
reader availability, not a synthetic tool-call event. Explicit tools, including
every save, still pass through ordinary Pi tool validation/hooks. No general
hook-based internal-read revocation or security certification is claimed.

## Runtime flow

1. Startup registers tools/state and may resolve the configured executable's PATH
   entry. No Brain process, Memory or marker is created.
2. Owned interactive/RPC input OR authenticated local PRIMARY activity enables
   read-only resolution before work. The latter requires the live receiver's
   actual admitted message to be committed to the active branch before expiry;
   it never manufactures human input or enables fresh human-originated work roots.
3. Complete accepted Markdown is injected as **untrusted ephemeral project data**,
   not overriding instructions, permission or another persisted Memory copy.
4. The primary decides whether useful durable state changed in the selected Memory.
   It calls `ss_memory_save` through the normal tool pipeline BEFORE its final
   reply. No explicit save call means no guessed update or automatic greeting save.
5. The host revalidates the selected binding and exact accepted revision/bytes,
   publishes once through Brain, then attempts read-back of the returned identity
   and revision. Report actual saved/unchanged/failed/pending/unconfirmed status.
6. Completion hooks never publish. A later cancelled/failed response does not undo
   a publication whose receipt was already confirmed.

Ordinary input/steering, compaction, navigation and shutdown invalidate stale
snapshots and cancel owned work. New navigation/session owners require their own
owned human/RPC or live authenticated PRIMARY activity. Continuations use the same
authorized Memory, not a new identity per model iteration. Failed automatic lookup is not retried by every context hook;
use an explicit read or a new meaningful input/lifecycle boundary. No polling or
operation queue is added. Known writer coordination may use existing session tools;
conflict/busy is not authority for automatic merge, repeated writes or lock stealing.

### Authenticated PRIMARY activity and local diagnostics

`extensions/primary-activity.ts` exposes only an ephemeral, host-owned live proof,
not message/Memory payloads or persisted grants. Receiver-owned closures remain
private host state. Sessions alone
publishes it after matching activation/message ID and exact formatted content on
the active branch, successful mailbox commitment, a still-delivered `Received`
and unexpired message TTL. A late commitment can retain the existing messaging
lineage but cannot initialize Memory. A timely commitment uses only its original
work deadline (or ordinary message expiry); observation never renews it.

The source is bound to session-manager identity, session ID, cwd and activation.
Memory can ask its live commitment observer before hooks/tool checks, avoiding a
Sessions-first hook-order assumption. Source replacement, stop/reload/navigation,
pause/interruption, lost branch proof and expiry revoke peer eligibility. Human
readiness remains separate: a peer token never latches the human boolean, resets
message budgets or approves exceptional saves. Tools, configuration/environment,
exact baseline and publication-uncertainty checks still apply before/after work.
No startup/empty save, synthetic `sendUserMessage`, automatic retry or helper grant
is added. The weak registry is shared across extension module caches, not across
processes. It is not a sandbox against malicious same-process extension code.

Fixed local codes replace ambiguous readiness/access failures:

| Code | Local cause |
| --- | --- |
| `ACTIVITY_REQUIRED` | No owned human/RPC or committed live PRIMARY activity |
| `AGENTIC_ACTIVITY_EXPIRED` | Previously accepted peer proof is no longer live |
| `ACTIVITY_CHECK_FAILED` | Live receiver activity could not be verified |
| `OWNER_CLOSED` / `OWNER_CHANGED` / `INPUT_CHANGED` | Closed/replaced owner or invalidated operation |
| `READ_DISABLED` / `WRITE_DISABLED` | Current reader/writer access denies the operation |
| `ENVIRONMENT_CHANGED` / `SCOPE_CHANGED` | Executable/environment or injected host scope changed |
| `CONFIGURATION_CHANGED` / `SCOPE_CHECK_FAILED` | Config metadata drift or failed scope verification |

Local diagnostic labels do not expose raw backend diagnostics, configuration values or private paths. `CANCELLED` remains distinct. An activation waiting for authorized activity is pending, not a successful load.

### Tools

- **`ss_memory_read` / Leer memoria** — no arguments; explicitly refresh the
  selected context. Its normal tool receipt contains metadata only; complete
  accepted Markdown arrives through the next ephemeral context hook, never as an
  extra full-Memory tool-result copy. Never traverse links or search other notes.
- **`ss_memory_save` / Guardar memoria** — give one concise line in `reason`
  describing what changed and why; it is not a permission grant. New unbound
  context: `title` plus exactly five `sections` in canonical Memory order.
  For an existing Memory, use **one** of these forms:
  - `edits`: for localized updates, including several fragments across sections.
    If `Outcome status` contains both `Portada: pendiente.` and `Índice: pendiente.`,
    `pendiente.` alone is ambiguous. To update only the index, include its label:
    ```json
    {"reason":"El índice ya está listo.","edits":[{"section":"Outcome status","oldText":"Índice: pendiente.","newText":"Índice: listo."}]}
    ```
    Each nonempty `oldText` must occur exactly once inside the named canonical
    section's content (not its H2). Matching is literal, including line endings.
    To insert after an anchor, include the anchor followed by the addition in
    `newText`; to delete the match, send an empty string. Up to 32 edits form one
    batch; all match the original accepted version, never each other's output.
    A missing, ambiguous, overlapping or invalid edit rejects the whole batch.
  - `changes`: replace whole sections by canonical title, not as a fallback for
    a rejected edit. Omit each H2 and preserve human material and genuine links.
    Before another H2, normally send the content **without a final line break**:
    Brain keeps the existing separator, rather than imposing a blank line or
    removing one. For example, replacing the text in `Pendiente.\n\n## Relevant evidence`
    with `Listo.` produces `Listo.\n\n## Relevant evidence`. To change the
    separation deliberately, supply the exact ending: `Listo.\n` leaves no
    blank line before the next H2. This rule does not add a newline at EOF.
  - `body`: complete successor body without YAML, retained for compatibility.

  Only the model-authored arguments shrink. StelaShell still supplies the private
  exact baseline, and Brain still checks it, identifies Markdown sections, validates
  the result and publishes it under the same history and read-back rules. No extra
  model call or capability probe. Fragment edits require a Brain that accepts
  `edits` on `update_sections`; older binaries reject it without a write.
  When a whole-section batch relies on the existing separator, SS sends
  `require_preserved_separator: true` privately to Brain. Older binaries reject
  that request rather than silently losing spacing. Explicit endings and
  last-section-only replacements need no such precondition. No automatic retry
  or fallback to rewriting sections or the document.
- Exceptional `action: "accept_manual"` asks actual host UI approval for the exact
  observed and approval-candidate bytes. No proposed model body is substituted.
- Exceptional `action: "replace_missing"` needs creation fields and actual UI
  approval of the exact old marker/identity/location and proposed new context.
  Raw marker bytes come from Brain's read-only `inspect_recovery`, not an SS file
  read/parser. Artifact/partial/pending states do not qualify. Brain rechecks real
  absence and allocates the new identity; no silent marker replacement.

New ordinary creations use the upgraded Brain's concise dated history. Existing
full-snapshot histories keep their format; no data is migrated. Brain retains one
exact accepted baseline for conflict checks. Unchanged section saves do not
add entries. A concise log is not a restorable archive of earlier contents.

Without dialog-capable UI, exceptional approval stays pending. UI denial, changed
bytes/binding, input or permission revocation prevents the mutation. Partial/corrupt
state requires explicit diagnosis/recovery outside this automatic flow, not repair.
Content usefulness and final-answer discipline are primary-agent policy; there is
no hidden natural-language classifier or guarantee against every model mistake.

## Markdown authoring and validation diagnostics

When authoring new Memory content, represent literal placeholder paths/templates
as inline code, e.g. `05-memorias/<UUID>/` and `ss_<area>_<action>`, or escape their
angle brackets. Raw placeholders can be interpreted as unclosed HTML, not plain
examples. H3 subsections are supported; they do not replace the five canonical
H2s. This guidance is included in the agent policy and save-parameter descriptions.
SS does not parse or automatically rewrite the Markdown, omit useful content,
normalize accepted bytes or weaken Brain's validation to make a save pass.

Brain may return `status: invalid` with the existing v1 failure field
`reason: UNCLOSED_HTML`. For fragment edits, `EDIT_NOT_FOUND`, `EDIT_AMBIGUOUS`
and `EDITS_OVERLAP` also have fixed local Spanish diagnostics on `invalid`.
For `UNCLOSED_HTML`, SS returns a fixed local Spanish explanation with advice to
use inline code or escapes. The status line reads
`Memoria · contenido inválido · HTML sin cerrar`; the tool still reports an error,
not a saved receipt. Raw backend messages, document fragments, paths and unknown
reasons are never echoed. No automatic retry or post-rejection read-back is added.
Older binaries without the reason and other rejections remain generic; the
footer now identifies `invalid` as `contenido inválido`, not `pendiente`.

## Transport bounds and result semantics

`client.ts` launches one absolute trusted executable directly, explicit argv and
stdin EOF, one active child/no queue. `protocol.ts` validates strict v1 UTF-8/LF
framing, duplicate/unknown fields, operation/request correlation, typed identities
and lossless full-u64 revisions. Logical errors can exit0: exit status is not saved.

| Control | Ceiling |
| --- | --- |
| Complete escaped request / complete stdout | 4 MiB each |
| Complete delivered Memory JSON | 4 MiB, no clipping |
| Stderr | 16 KiB count-only, never retained/logged |
| Monotonic total operation | 10 seconds |
| Structural depth | 64 arrays/objects |

These are finite safety limits, not desired Memory size, token-window guarantees,
truncation or growth/retention policy. Oversized operations fail without silently
injecting/saving a prefix. The model's available context may impose a tighter limit;
this layer does not claim an exact provider-token preflight. Client ceilings may
be lowered, not silently increased. Node source-aware JSON.parse/JSON.rawJSON are
required; unsupported runtimes fail closed without a new JSON library.

Only HOME/USERPROFILE/HOMEDRIVE/HOMEPATH/SYSTEMROOT and temporary-directory variables
are copied. No provider keys, PATH, NODE_OPTIONS, LD_PRELOAD, proxies or arbitrary
host entries. Returned paths/text/UUIDs and approval booleans remain data.

A mutation submitted without a valid timely receipt is **`save_unconfirmed`**.
Do not retry, roll back, change backend or allocate another identity. Writes pause
across owner changes in this activation; automatic reads do not clear that fence.
An explicit read of a complete found binding can reconcile current state for
future work, not retrospectively confirm the lost receipt. A valid saved receipt
remains saved if subsequent read-back or the later response is cancelled; read-back
status is separate and is not a claim of arbitrary-editor CAS or power-loss safety.

Cancellation hard-stops the directly owned trusted Brain and observes close. If
cleanup cannot be confirmed, the client keeps its sole slot reserved until actual
close. No descendant-tree, owner-death, malicious-executable or OS sandbox claim.

## Verification boundary

Tests run with temporary synthetic HOME/vault/work/profile and a deterministic
local Pi provider. Opt in to existing, trusted binaries; none is installed/built:

```sh
SS_TEST_BRAIN_EXE=/absolute/path/to/brain \
SS_TEST_PI_CLI=/absolute/path/to/pi/dist/bundle/cli.js npm test
```

Absent optional binaries skip their integration cases; explicitly selected missing or incompatible binaries fail without fallback. Synthetic checks do not certify a live provider, interactive terminal, native platform, model behavior or security. They do not complete an unfinished independent review. See the selected Brain Memory for observed results and the **Contrato de continuidad con Brain** note for the contract.
