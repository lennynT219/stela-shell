# Runtime inventory for a future installer

This is a read-only inventory, not a package, installer, or approval to redistribute binaries. It does not change Pi's loading routes or infer an installed profile.

```sh
node packaging/runtime-files.mjs linux
node packaging/runtime-files.mjs windows
```

The report follows the relative literal module and resource references from `package.json#pi.extensions`. It checks that the files exist as ordinary checkout files and that direct dependency versions match `package-lock.json`. It does not execute extensions. Review constructed paths and changes to host integrations separately: a static inventory does not prove a clean installation or that a binary is compatible.

| Keep in the execution payload | Keep in Git or prepare separately |
| --- | --- |
| The seven extension entries and their shared modules, including `extensions/blocks/` and the compiled Stela art. | Tests, fixtures, editable SVG/HTML, the approved cover, and the artwork generators. They are not runtime dependencies. |
| The three active prompt documents under `extensions/{method,subagents}/assets/` and the Web extraction worker. Include the applicable third-party notices. | Rust sources and both `Cargo.lock` files are build inputs. Do not copy whole `target/` or `node_modules/` trees from a developer's checkout. |
| The POSIX supervisor for Linux. On Windows, place a compatible `stela-job.exe` and `stela-sessions.exe` in the distinct paths reported by the inventory. They are not interchangeable. | Pi and its runtime, Brain, and the Codex SDK's locked platform dependency are supplied by their own channels. A build is not implicit in the inventory; check the available platform artifact before release. |
| The package manifest and lockfile; keep Pi's one loading route per extension. | Never package `.brain.toml` or its lock, the vault, profiles, junctions, logins, sessions, or previews. The development binding remains untouched. |

The inventory is conservative: it lists the shared source graph for both targets, including platform adapters. A Windows binary marked present is only an existing file, not a verified release artifact. Codex and Brain retain separate account and context controls. Node worker limits remain a requirement for Web's HTML extraction; this inventory does not enable an alternate extractor.

## Verification before v1

- Run `npm test` with a packaged Pi CLI (`SS_TEST_PI_CLI`), a compatible Brain in disposable vaults (the applicable `SS_TEST_BRAIN*_EXE` variables), and the native tools for the target. Record skips separately from passes. On Windows also verify both Rust targets. On Linux exercise both Pi terminal layouts where the fixture covers them; a Windows render or a static review is not a Linux PTY run.
- For the SVG oracles in `extensions/sessions/tests/{animated-mascot,tool-faces}.test.ts`, supply Python 3, Pillow with `Image.Resampling` and `getbbox(alpha_only=...)`, and `rsvg-convert` on `PATH`. The animation oracle also checks the calm PNG and its four crops against the still SVG. Set `SS_TEST_PYTHON` to an absolute Python path if needed. Normal checks report missing prerequisites as skips; set `SS_REQUIRE_ART=1` for a release check so they are not counted as verified. A wrong rendered image or a failed oracle is an error in either mode.
- Run the Linux `footer-meters.test.ts` and `mascot-wrap.test.ts` scenarios with packaged Pi: narrow/wide reflow, indexed and uncolored meters, footer placement, preserved draft and focus, and both Kitty layouts. Before switching the mascot's first tool frame to the tile bank, regenerate it from the same atlas, compare decoded RGBA for all 23 full portraits and 92 bands independently and verify both Kitty renderers. Keep the existing runtime art and sources until those checks pass.
- Check the exact distribution's notices before redistribution. `boolbase@1.0.0` declares ISC in the lock and installed metadata, but lacks a bundled standalone notice. The upstream [LICENSE](https://raw.githubusercontent.com/fb55/boolbase/master/LICENSE) is available; that branch URL is not a verified attachment to the locked npm release. This does not close the version-specific notice gap. Retain the [Web notices](../extensions/web/THIRD_PARTY_NOTICES.md) and review the exact Codex and native binary notices as well.
- Validate one load per extension in a clean disposable profile on each target and the Panel, Brain reads, and `/ss-images` status without starting generation. Actual installation, signing, delivery and updates are a separate step.
