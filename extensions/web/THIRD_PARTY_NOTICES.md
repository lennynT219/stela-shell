# Third-party notices

## pi-web-access

Source basis: `pi-web-access@0.47.0` by Nico Bailon, repository `https://github.com/nicobailon/pi-web-access`, registry Git head `322e44fafc1aaa691779cdf2116584e67edd7645`.

Inspected npm archive integrity:

```
sha512-Z176wTJjHw9Y+NpZ3WxOmKnh/7Sy3mu4QR05nBS/v6GRd5Cp7g5GnLIzI9LOT1IdR1105qXFS+L3LBUfkOMy8g==
```

Selected upstream source has been adapted, not imported as a runtime dependency:

- `search.ts`: `callExaMcp`, `parseMcpResults` and narrow JSON-result normalization from upstream `exa.ts`. Local changes include required explicit `objective`, fixed keyless backend, shared pinned transport, strict request-bound JSON/SSE framing, finite structural expansion, bounded source fields and stable redacted errors; no discovery, retries, fallback or implicit page fetch.
- `read.ts` / `extract-worker.mjs`: charset/title handling based on `readTextResponseWithLimit`, the LinkeDOM/Readability part of `extractViaHttp` and `loadTurndown`'s ATX/fenced configuration from `extract.ts`. Local changes include fatal decoding, one bounded Node worker with owned cleanup, complexity/output limits, URL/active-node cleanup, preserved code-language classes and explicit insufficient/fragment states. No optional extraction engines or network/model calls are included in the worker.
- `network.ts` and parser-lifecycle orchestration also selectively rework StelaShell's historical `bdcfdc6` utilities. They are adapted and newly tested, not a restoration of the retired reader/API/profile or an inheritance of its guarantees.

Retain the upstream license below with substantial reused code. No endorsement, full upstream feature coverage, runtime identity or security certification is implied.

### Upstream license (verbatim)

MIT License

Copyright (c) 2025 Nico Bailon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Web dependency license inventory

The root manifest pins `linkedom@0.18.15`, `@mozilla/readability@0.6.0` and `turndown@7.2.5` for Web. Installation used the root lockfile with lifecycle scripts disabled. The table lists all 23 resolved Web package versions (three direct and 20 transitive). `htmlparser2` needs different major versions of several DOM packages than `css-select`; keep the nested notices as well as the top-level ones. Lock/version/license metadata, bundled notice-file presence and `npm ls --all` consistency were checked; this is not a complete security or legal audit, latest-version assertion or publication authorization.

| Component | Resolved version | License | Bundled notice file |
| --- | --- | --- | --- |
| `@mixmark-io/domino` | `2.3.0` | BSD-2-Clause AND MIT | `node_modules/@mixmark-io/domino/LICENSE` |
| `@mozilla/readability` | `0.6.0` | Apache-2.0 | `node_modules/@mozilla/readability/LICENSE.md` |
| `boolbase` | `2.0.0` | ISC | `node_modules/boolbase/LICENSE` |
| `css-select` | `7.0.0` | BSD-2-Clause | `node_modules/css-select/LICENSE` |
| `css-what` | `8.1.0` | BSD-2-Clause | `node_modules/css-what/LICENSE` |
| `cssomnom` | `0.1.12` | Apache-2.0 | `node_modules/cssomnom/LICENSE` |
| `dom-serializer` | `3.2.0` | MIT | `node_modules/dom-serializer/LICENSE` |
| `dom-serializer` | `2.0.0` | MIT | `node_modules/htmlparser2/node_modules/dom-serializer/LICENSE` |
| `domelementtype` | `3.0.0` | BSD-2-Clause | `node_modules/domelementtype/LICENSE` |
| `domelementtype` | `2.3.0` | BSD-2-Clause | `node_modules/htmlparser2/node_modules/domelementtype/LICENSE` |
| `domhandler` | `6.0.1` | BSD-2-Clause | `node_modules/domhandler/LICENSE` |
| `domhandler` | `5.0.3` | BSD-2-Clause | `node_modules/htmlparser2/node_modules/domhandler/LICENSE` |
| `domutils` | `4.1.2` | BSD-2-Clause | `node_modules/domutils/LICENSE` |
| `domutils` | `3.2.2` | BSD-2-Clause | `node_modules/htmlparser2/node_modules/domutils/LICENSE` |
| `entities` | `9.0.0` | BSD-2-Clause | `node_modules/entities/LICENSE` |
| `entities` | `7.0.1` | BSD-2-Clause | `node_modules/htmlparser2/node_modules/entities/LICENSE` |
| `entities` | `4.5.0` | BSD-2-Clause | `node_modules/htmlparser2/node_modules/dom-serializer/node_modules/entities/LICENSE` |
| `html-escaper` | `3.0.3` | MIT | `node_modules/html-escaper/LICENSE.txt` |
| `htmlparser2` | `10.1.0` | MIT | `node_modules/htmlparser2/LICENSE` |
| `linkedom` | `0.18.15` | ISC | `node_modules/linkedom/LICENSE` |
| `nth-check` | `3.0.1` | BSD-2-Clause | `node_modules/nth-check/LICENSE` |
| `turndown` | `7.2.5` | MIT | `node_modules/turndown/LICENSE` |
| `uhyphen` | `0.2.0` | ISC | `node_modules/uhyphen/LICENSE` |

Direct-library copyright notices include Andrea Giammarchi / @WebReflection (LinkeDOM, ISC), Arc90 Inc (Readability's Apache-2.0 notice), and Dom Christie (Turndown, MIT). Their bundled licenses remain installed unmodified; Readability's notice references the Apache-2.0 terms at https://www.apache.org/licenses/LICENSE-2.0.

`boolbase@2.0.0` includes its ISC notice. The `@mixmark-io/domino` license file contains both the BSD-2-Clause and MIT notices; preserve both.

Preserve all applicable dependency notices/terms when distributing substantial reused code or a bundled tree. Ordinary `node_modules` are ignored by Git and restored from the root lock. This inventory identifies attached notice/metadata files, not a separate package publication.
