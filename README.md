# Visual Image Studio

Visual Image Studio is a local-first Codex plugin for a reviewable visual workflow:

`prompt -> structured composition -> deterministic SVG preview -> explicit approval -> image generation -> annotated review -> targeted edit`

The plugin does not call an image model by itself. It emits auditable generation/edit effects; the host executes the approved effect with its image tool and records the resulting local artifact.

## Codex tools

- `visual_project_open` — create or resume a project.
- `visual_project_advance` — apply one version-checked intent.
- `visual_project_read` — read project state and immutable revisions.
- `visual_artifact_record` — import a local PNG, JPEG, WebP, or GIF for the active image effect.
- `visual_studio_open` — open the MCP Apps composition/review canvas.

The bundled `visual-image-workflow` Skill coordinates the full approval flow. Image generation and editing remain explicit host actions; the plugin never publishes content.

## Development

```powershell
pnpm install
pnpm verify
```

`pnpm verify` runs TypeScript checking, Vitest, and both production bundles.

The default server uses stdio:

```powershell
node dist/server.js
```

The token-protected Local Web fallback can be started for an existing project:

```powershell
node dist/server.js --web --project <project-id>
```

It binds only to `127.0.0.1`, uses an expiring bearer token, forwards only the five fixed tools, and serves only artifacts referenced by durable project snapshots.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for domain boundaries and state transitions.
