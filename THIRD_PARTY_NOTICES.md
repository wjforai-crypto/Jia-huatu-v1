# Third-party software and technical attribution

Last audited: 2026-08-06
Dependency source of truth: `package.json` and `pnpm-lock.yaml`

This document distinguishes three different relationships:

1. **Original project code** — the composition schema and deterministic SVG renderer, workflow state machine, Artifact Store, revision graph, version gallery, review model, masks, host adapters, and Jia Huatu v1 UI integration are implemented in this repository.
2. **Use of open-source APIs and libraries** — the project imports the packages listed below and follows their public APIs, protocols, and documented integration patterns.
3. **Copied or ported source** — the current Git history and source audit found no business code identified as copied, ported, or adapted from a specific third-party repository. This is a scoped repository audit, not a claim that general software patterns are proprietary.

Jia Huatu v1 is not a fork of any one upstream GitHub project. The project-level All Rights Reserved notice applies only to original Jia Huatu v1 material. It does not alter the rights granted by third-party licences.

## Direct runtime dependencies

| Project | Locked version | Licence | How Jia Huatu v1 uses it |
|---|---:|---|---|
| [MCP Apps SDK](https://github.com/modelcontextprotocol/ext-apps) (`@modelcontextprotocol/ext-apps`) | 1.7.5 | MIT | Registers MCP App tools/resources and provides the app/host `PostMessageTransport` bridge for the embedded studio UI. |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) (`@modelcontextprotocol/sdk`) | 1.30.0 | MIT | Implements the MCP server, stdio transport, tool contracts, resource results, and protocol types. |
| [Fabric.js](https://github.com/fabricjs/fabric.js) (`fabric`) | 7.4.0 | MIT | Supplies selectable and transformable canvas objects for rectangles, ellipses, paths, arrows, and editable text in the image-review darkroom. |
| [Zod](https://github.com/colinhacks/zod) (`zod`) | 3.25.76 | MIT | Validates MCP tool input and structured runtime data. |

The deterministic SVG composition renderer is project code and does not use a third-party SVG rendering library. HTML, SVG, Canvas, DOM, Fetch, CSP, and related Web APIs are platform standards rather than copied project code.

## Development, build, and CI tools

| Project | Locked/selected version | Licence | Role |
|---|---:|---|---|
| [TypeScript](https://github.com/microsoft/TypeScript) | 5.9.3 | Apache-2.0 | Language, type system, and static checking. |
| [esbuild](https://github.com/evanw/esbuild) | 0.27.7 | MIT | Bundles the browser UI and Node.js server. Builds retain external legal comments and copy this notice into `dist/`. |
| [Vitest](https://github.com/vitest-dev/vitest) | 4.1.10 | MIT | Unit and integration tests. |
| [DefinitelyTyped / Node types](https://github.com/DefinitelyTyped/DefinitelyTyped) (`@types/node`) | 24.13.3 | MIT | Node.js TypeScript declarations. |
| [Node.js](https://github.com/nodejs/node) | 20+; CI uses 22 | Project licence in upstream repository | Runtime and standard-library APIs. Node.js is not vendored into this repository. |
| [pnpm](https://github.com/pnpm/pnpm) | 10.30.3 | MIT | Reproducible dependency installation and lockfile management. |
| [GitHub Actions checkout](https://github.com/actions/checkout) and [setup-node](https://github.com/actions/setup-node) | v4 | MIT | Public CI checkout and Node.js setup only. |

## Transitive dependencies

The resolved production dependency tree contains packages under these licence expressions:

- MIT and MIT-0
- ISC
- Apache-2.0
- BSD-2-Clause and BSD-3-Clause
- BlueOak-1.0.0
- dual/multi-licence expressions including `(MIT OR WTFPL)` and `(BSD-2-Clause OR MIT OR Apache-2.0)`

Development-only transitive packages additionally include MPL-2.0 components used by the test/build toolchain. No GPL or AGPL package was reported by `pnpm licenses list --prod` in this audit. The exact dependency graph and versions are recorded in `pnpm-lock.yaml`; installed packages retain their own licence files in `node_modules`.

## External services and host capabilities

Codex, ChatGPT Images / `image_gen`, and any future remote image provider are host services, not bundled open-source dependencies of this repository. Jia Huatu v1 produces effects and structured edit packets for a host to execute; use of those services remains subject to their separate terms.

## Distribution requirement

When distributing a built `dist/` directory or another binary bundle, include:

- this `THIRD_PARTY_NOTICES.md` file;
- the project `LICENSE` file;
- any `.LEGAL.txt` files emitted by esbuild; and
- any additional notices required by the exact bundled dependency versions.

If dependencies change, regenerate the licence inventory with `pnpm licenses list --json`, update this file, and review the new lockfile before release.
