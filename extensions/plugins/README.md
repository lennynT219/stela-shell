# Optional plugins · `/ss-plugins`

Sessions includes the **manager**, not any optional package. Use the primary Pi TUI in a trusted working folder, with the chat idle and its queue empty. After updating Sessions, load it once with `/reload` or start a fresh Pi. No extra profile link, repository marker, dependency installation or Brain binding is needed.

## Operator workflow

- Open `/ss-plugins` in a trusted, idle primary TUI. Type to filter installed plugins by ID, version or declared author. Use ↑/↓ to select, Intro to open actions, and Esc to return to the selected row with its filter intact. Esc in the list clears a filter first, then closes the manager. At 84 columns or more the list and summary share one screen; narrower terminals show the actions separately. Navigation does not fetch releases or authorize code. Reviews and permissions still use Pi selectors.
- **Instalar…** accepts an absolute `.ssplugin` or `latest.json` path (also offline) or a fixed public GitHub Releases asset URL. A prepared development directory is a separate option. The optional static catalog is a third-party directory, not an official store. No package can be classified as official here, even if an older record or catalog claims otherwise.
- Review origin, author, platform, tools and OS access. **Ver ficha completa** shows details. Installation starts inactive; the plugin summary opens without needing to run the command again. **Activar…** offers the available scopes in one permission dialog. A session grant ends on exit, chat replacement or reload; a remembered grant is for the exact canonical working folder and profile.
- **Configurar** accepts non-secret JSON (8 KiB maximum) and revokes activation in that folder until confirmed again. **Desactivar** withdraws access here. **Desinstalar** removes the registration and only verified package files, not the source or plugin data. Pi can retain inert tool definitions or a slash suggestion until reload.
- No startup downloads, global activation, implicit approval or manager tool for models. Plugins run with the user's OS permissions, not in a sandbox.

## Versioned distribution file

Use a Node runtime with native TypeScript stripping (tested with Node 24). The [packer](../../packaging/pack-plugin.mjs) is an authoring CLI in the StelaShell checkout, **not** a Pi tool. From the checkout:

```sh
node --experimental-strip-types packaging/pack-plugin.mjs /absolute/path/to/prepared /absolute/path/to/example.ssplugin
```

The destination is required, its parent must already exist and the CLI never overwrites. It reads only `stela-plugin.json`, `entry` and `files` in manifest order, verifies the round trip and prints JSON containing `path`, `files` and `listing` (including the complete file's lowercase SHA-256). Unlisted files, settings and databases are not scanned or copied. **Never declare private files**: the packer does not decide whether explicitly declared bytes contain secrets. Build the adapter and any companion binaries separately for the **packing host**. Its `process.platform-process.arch` (e.g. `linux-x64` or `win32-x64`) is recorded even for `.mjs` because companions may be native. It is not cross-compilation, executable inspection, signing or publication.

`SSPLUGIN/1` is an uncompressed binary container. In order:

1. The ASCII string `SSPLUGIN/1` followed by LF (11 bytes in total), then 32 **raw** bytes of SHA-256 of the complete remaining body.
2. Body: ASCII target, LF, then one frame per file. Each frame is a nonzero unsigned 32-bit **big-endian** length followed by that many unmodified bytes. The first frame is the UTF-8 descriptor (≤64 KiB), the second the entry, then zero to twelve declared files (entry and companions together ≤64 MiB).
3. No filenames outside the validated descriptor, no extra frames, trailing data, links, paths, executable metadata or compression. Readers require this exact format, digest, current host target and API 1. Releases use `major.minor.patch` with optional dot-separated prerelease identifiers, no build suffix, empty identifiers or leading zeroes in numeric identifiers. Legacy development folders remain readable, but ambiguous versions cannot be packaged or compared for an update.

Three distinct checks: the embedded checksum detects body corruption; the **archive SHA-256** covers every byte and is compared to the selected catalog row when present; the **copy SHA-256** binds the installed names and bytes as specified under Package API 1. A modified file can be rehashed by its author. **None of these authenticate a publisher**. No official repository, public key, signing service or implicit catalog is configured. Verify publisher identity and checksums via an independent trusted channel.

## Static catalog and network policy

Set `SS_PLUGINS_CATALOG` in the environment of the Pi process to the absolute path of a static `.json` file or a public GitHub JSON URL. If unset, enter the source at **Explorar catálogo…**; this does not save a default. A local JSON catalog is inspectable offline; to install offline select a local archive separately. With `--offline` or `PI_OFFLINE` set, the manager makes **no** plugin network requests. This does not sandbox an active program.

URL templates (replace placeholders; no default endpoint):

- Catalog: `https://raw.githubusercontent.com/OWNER/REPO/REF/path/catalog.json` or `https://github.com/OWNER/REPO/releases/download/TAG/catalog.json`.
- Artifact: `https://github.com/OWNER/REPO/releases/download/TAG/NAME.ssplugin`. Use simple ASCII segments without spaces or URL encoding, and a fixed tag, not `/latest/`.

Each remote catalog lookup needs **Consultar catálogo**; selecting an artifact is a separate request. Only the chosen public URLs are requested, never the installed list, settings or credentials. The manager uses public-address DNS checks and pinned HTTPS without ambient credentials, cookies, proxies or API tokens. No query, fragment, custom port or arbitrary redirect; a GitHub release may redirect once to its HTTPS asset on `release-assets.githubusercontent.com` or `objects.githubusercontent.com`. The transient signed URL is not recorded. Transfers have a 60-second bound and separate wire and decoded size limits. Failure does not change an installation. There is no background sync or on-disk download cache.

Catalog JSON is UTF-8, at most 512 KiB. Start with `{"catalog":1,"entries":[]}`. For each entry copy the packer's **`listing`** object exactly and add `channel` (`community` or `official`), `url` and optionally `summary` (one line, ≤180 characters). This illustrates the shape with **fictitious** values and a non-working checksum, not a configured repository:

```json
{
  "catalog": 1,
  "entries": [{
    "channel": "community",
    "summary": "Synthetic echo example",
    "api": 1, "target": "linux-x64",
    "id": "example", "publisher": "Example Lab", "version": "1.0.0",
    "command": "ss-example",
    "tools": [{"name":"ss_example_echo","mode":"query"}],
    "url": "https://github.com/OWNER/REPO/releases/download/v1.0.0/example.ssplugin",
    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
  }]
}
```

Maximum 256 entries; one current release per `(id, target)`. Omit `command` when absent. No authority, activation, installer or verification fields. The index is untrusted data. Incompatible targets/API versions can be inspected but not downloaded through the catalog. An index mismatch in hash, ID, version, publisher, target, command or ordered tool names/modes stops installation. Catalog-only labels and summaries never reach Pi as plugin instructions.

## Reviewed updates

**Actualizar desde el origen** checks only when selected. A local file or development directory must be updated at the same stored path. Alternatively, select an absolute path to a local `latest.json` in **Instalar…** or **Actualizar con otro archivo o enlace…**. It contains exactly `{"version":"0.13.0-personal","file":"v0.13.0/finance.ssplugin"}` (example). The package must stay within the JSON's directory tree, and its manifest version must match. The JSON remains the stored origin after each update. If it points to the exact installed package, **Adoptar origen** changes only its source metadata, without reinstalling or deactivating it. A GitHub source checks the repository's stable `releases/latest/download` route using the exact original asset filename, accepts only a fixed-release redirect in that same repository for the same asset, and then validates the archive. No directory scans, guessed filenames, preview channel, or background requests. If the filename changes or the source disappears, use **Actualizar con otro archivo o enlace…**. Switching to another source is part of the reviewed replacement.

An update requires the same ID and declared author, a strictly newer version, and one final **Actualizar** confirmation showing capability and source changes. It keeps the previous activation scope, per-folder settings and data locations. The code UUID is new, so an old callback cannot run the new code. A running session can reload the updated declarations at the next management or turn boundary, subject to Pi's filters and conflicts. A failed activation does not authorize additional tools. The new version can access existing plugin data: **StelaShell does not migrate it**. Each operation's own confirmation still applies. Cancelled or rejected replacement leaves the previous installation alone; a completed replacement never undoes prior work.

## Trust and storage

**Neither Pi extensions nor these programs are sandboxed.** The manager does not import arbitrary extension factories into Pi. It starts an approved executable only on use, with a minimal environment and no shell. It still runs as your OS account, can access files and network, and can disregard its declared behavior. The labels `query`, `review`, `publisher` and the digest do not establish safety. Inspect third-party code and use OS isolation if you need a real boundary. A profile is not a defense against Bash, same-account processes, malicious Pi extensions, filesystem races or manual changes to the registry. Sessions' `edit`/`write` prompts do not mediate external programs. Tool inputs and outputs may reach the model and remain in the chat; return only what is necessary.

The store is `<Pi profile>/ss-plugins/`, outside the project, not `extensions/`. The profile and project must not contain each other. Use a private, local, operator-controlled profile (on POSIX, owned by the user and not group/world writable). The manager uses a bounded `registry.json`, an exclusive writer lock and snapshot comparison; no settings.json writes. Copies are under `<installation UUID>/`, and `data/<installation UUID>/<hash of canonical cwd>/` is a separate suggested data location. The plugin creates its own private data directory **only when needed**. Keep SQLite, sidecars, exports and backups outside the code directory and Git. On a normal failure before registry replacement, the manager attempts to discard only this operation's staged files. There is no crash recovery or automatic migration. If a lock or orphaned copy remains after interruption, inspect it separately before any manual recovery.

The manager checks the copy against the reviewed digest at activation and before execution. New, altered or unregistered tools cannot authorize installation. Names are scoped and collisions fail closed. If Pi filters a required tool (for example `--no-tools`, `--tools read` or `--exclude-tools 'ss_example_*'`), activation fails as a unit. Explicit negative modifiers and restrictive `defaultTools` selections are respected. Tools are `model-only`, not callable by Codemode. The manager reconciles Pi's dynamic refresh against the prior active names; Pi has no atomic registry transaction or public view of pending restored tools. Removing a required tool from the active selection blocks calls, not an instruction to reactivate it. Plugin tools require a direct interactive request; a new input, peer takeover or end of the agent run invalidates it. Commands are separate from tool selection. No background plugin worker or plugin-specific lifecycle hook runs at startup or after withdrawal.

## Package API 1

A distribution is a flat directory. Example `stela-plugin.json` (UTF-8, at most 64 KiB):

```json
{
  "api": 1,
  "id": "example",
  "version": "1.0.0",
  "publisher": "Example Lab",
  "entry": "main.mjs",
  "command": "ss-example",
  "instructions": "Use ss_example_echo only when asked to echo a message.",
  "tools": [{
    "name": "ss_example_echo",
    "label": "Repetir",
    "description": "Return the supplied text.",
    "mode": "query",
    "parameters": {
      "type": "object", "additionalProperties": false,
      "properties": { "text": { "type": "string" } }, "required": ["text"]
    }
  }]
}
```

Minimal `main.mjs`:

```js
import { readFileSync } from "node:fs";
const call = JSON.parse(readFileSync(0, "utf8"));
const text = call.kind === "command" ? "Example ready" : call.args.text;
console.log(JSON.stringify({ type: "result", text }));
```

- `api`, `id`, `version`, `publisher`, `entry` and `tools` are required. No unknown top-level keys, activation flags or install hooks. ID: 2–24 lowercase ASCII letters/digits, first a letter, excluding core names. Version: `major.minor.patch` with optional `-suffix`. Optional `command` must equal `ss-<id>`; optional single-line `instructions` (≤1,600 characters) are attached to the first active tool only. Provide a command or at least one tool.
- `entry` is a self-contained `.mjs` adapter run by the host JS runtime, or a native executable (extensionless on Linux, `.exe` on Windows). Optional `files` lists up to 12 additional files, e.g. a platform-specific CLI. Only declared files are copied. Portable flat ASCII names, no links, absolute file names, duplicate case variants or path components. Entry and files total ≤64 MiB. The SHA-256 input is each `filename:decimal-byte-length:` followed by its raw bytes, in order: descriptor, entry, then `files` in list order. The source is provenance, never a startup fetch instruction.
- Up to 24 distinct tools: `ss_<id>_<snake_case_action>` (≤64 characters), short Spanish `label`, English `description`, `mode` and `parameters`. Schemas are closed objects with `properties`, `additionalProperties: false` and optional `required`. Nested objects, arrays with `items`, `boolean`, `integer`, `number`, `string`, string `enum` and optional single-line descriptions are supported, to depth five. Validate all domain constraints again in the executable. Other schema features are rejected.
- Each phase starts a fresh process with the installed directory as cwd. Resolve bundled executables by absolute path; never interpolate a shell command. Do not rely on inherited `PATH`, account variables, `HOME`, shared process state or a TTY. Linux uses StelaShell's POSIX supervisor. Windows requires the separately prepared `stela-job.exe`; there is no unsupervised fallback.

**Wire format.** Read exactly one UTF-8 JSON object from stdin (newline terminated), write one UTF-8 JSON object to stdout, then exit 0. Request and response limits are 64 KiB each; 30 seconds per process, excluding the human dialog. No banners or progress on stdout. Stderr is not relayed. The manager supplies the fields below; model arguments are nested in `args`, never merged into the envelope.

```json
{"api":1,"requestId":"<uuid>","kind":"tool","name":"ss_example_echo","phase":"query","args":{"text":"hello"},"projectDir":"/work/example","dataDir":"/private/plugin-data","config":{}}
```

- A `query` must have no effects. Return `{"type":"result","text":"hello"}` or `{"type":"error","text":"safe explanation"}`. Text is non-empty, ≤32,768 characters, no terminal controls except LF and tab. The optional slash command receives `kind: "command"`, its name without `/`, raw string `args`, and `phase: "preview"`. It may return a read-only result, error or review request.
- A `review` tool always starts with `phase: "preview"`. Do not mutate, export or apply in this phase. Return an error or `{"type":"review","summary":"Exact operation and destination for the operator","token":"opaque-proposal-id"}`. The summary (≤1,200 characters) goes to a separate native permission dialog, not the model. Keep it short and exact; cancel if you cannot see all details. A token is a single line up to 512 characters, **not** proof of authorization. Only **Aplicar una vez** launches `phase: "apply"` with the original request ID, name, args, config and manager-supplied `token`. Cancellation never sends `apply`. No blanket approval or automatic retry. The adapter must bind the proposal to the exact fields and state, check freshness, apply transactionally and prevent replay. Return a safe result or error. A timeout, invalid reply or lost receipt is not evidence that no change occurred.

## Finance adapter and verification

Finance is distributed separately. The demo's Pi registration module is **not** a loadable API 1 package. Publish an adapter directory with `id: "finance"`, `command: "ss-finance"`, the nine existing `ss_finance_*` declarations, an entry such as `finance.mjs` and `files: ["finance-cli"]` (or the Windows executable). Alternatively implement stdin/stdout API 1 in a native entry. Do not register the demo separately or copy its database into the distribution. Translate `/ss-finance` into read-only help/status or a scoped review. Keep queries narrow. Use `review` for each operation and separately for **each SVG export**, with the exact proposal or output destination in the summary. Never carry one approval into another call, pass model-supplied confirmation flags or remove the CLI's own checks. Store no personal data in the manifest or manager settings.

For example, from the parent of `finance/` with the prepared `stela-plugin.json` in `finance/target/ss-plugins/finance/` and StelaShell checked out at `$HOME/Proyectos/StelaShell`, create a sibling file:

```sh
node --experimental-strip-types "$HOME/Proyectos/StelaShell/packaging/pack-plugin.mjs" finance/target/ss-plugins/finance finance/target/ss-plugins/finance.ssplugin
```

If the prepared directory has another name, change the first path. Select **Instalar desde archivo…** and enter the absolute path to `finance.ssplugin` on the host running Pi. For a different host target, prepare and pack that version there. No catalog is required.

Test with a temporary profile, two disposable working folders, a dummy database and a local provider. Install without activation and verify no command/tool or child calls. Activate for one chat, test a query, reject a proposal, approve another and cancel the SVG; inspect only synthetic effects. Restart and check session expiry. Remember in folder A, reopen A, then B and an untrusted context. Disable, retry an old call, uninstall, and compare the original dataset and source bytes. Verify the actual Windows helper and packaged native CLI separately before claiming platform support.

From the repository root, run the synthetic tests (the Linux PTY case needs Python 3 and `SS_TEST_PI_CLI` pointing at Pi's JS CLI):

```sh
SS_TEST_PI_CLI=/absolute/path/to/dist/cli.js node --experimental-strip-types --test extensions/sessions/tests/plugin*.test.ts
```

These tests use fictitious distributions, mocked GitHub transport, simulated consent or native TUI selectors, and no real plugin, account or usual profile. The Linux TUI exercises both local offline updates and a simulated catalog download, including Esc during transfer and a nine-tool review at 38 columns. They do not certify a live release download, a Finance build or a phone client.
