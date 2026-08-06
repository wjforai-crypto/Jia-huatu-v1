# Jia Huatu v1

Jia Huatu v1（公开仓库、npm 包与 Codex 插件标识：`Jia-huatu-v1`）是一个 local-first 的视觉工作流插件。它把自然语言意图变成可审阅的构图，再把真实图片交给宿主工具生成，并用可编辑批注和版本历史完成返修。

```text
prompt → structured composition → deterministic SVG preview
      → explicit approval → host image generation
      → annotated review → targeted edit → inspected revision
```

它不是通用绘图软件，也不会把 SVG、Prompt 或占位文件冒充成已生成的图片。

## 当前能力

- Schema 校验后的结构化构图文档与确定性 SVG 预演（画幅、主体、层次、镜头、留白和约束）。
- 可编辑构图预览与审图画布，支持矩形、椭圆、套索、笔刷、箭头、文字、保护区和扩图边界。
- 结构化批注、Overlay、change mask、preserve mask 与 Edit Packet；每个返修绑定明确的来源图片 Revision。
- 不可变 Revision DAG、分支/恢复、内容寻址 Artifact Store 和历史版本比较画廊。
- MCP stdio、MCP Apps、Headless，以及仅监听 `127.0.0.1` 的 token-protected Local Web 回退。

## 工作边界

插件只负责项目状态、构图/批注数据、Effect 和本地制品登记。生成与返修由宿主的 image tool（通常是内置 `image_gen`）执行；插件本身不持有模型调用能力，不自动上传、发布或删除图片。宿主如果不给出稳定的本地媒体或 Artifact 引用，需要用户显式导入生成结果后才能登记。

## 使用与开发

要求 Node.js 20 或更高版本，并使用仓库锁定的 pnpm：

```powershell
corepack enable
corepack prepare pnpm@10.30.3 --activate
pnpm install --frozen-lockfile
pnpm verify
```

`pnpm verify` 执行 TypeScript 检查、Vitest 测试和生产构建。默认 MCP Server 使用 stdio：

```powershell
node dist/server.js
```

需要浏览器回退时，可为已有项目启动 Local Web：

```powershell
node dist/server.js --web --project <project-id>
```

Local Web 只绑定 loopback，使用短期 bearer token、严格 CSP、固定工具面，并且只服务持久化快照引用的制品。

## MCP 工具与兼容性名称

公开品牌使用 `Jia-huatu-v1` / `Jia Huatu v1`；为兼容已有宿主，内部名称保持不变：

- `visual_project_open`：创建或恢复项目。
- `visual_project_advance`：按项目版本提交一个 Intent。
- `visual_project_read`：读取状态与不可变历史。
- `visual_artifact_record`：登记显式导入的 PNG、JPEG、WebP 或 GIF。
- `visual_studio_open`：打开 MCP Apps 构图/审图画布。

Skill slug 仍为 `visual-image-workflow`，Composition、Annotation、Headless 等 Schema 仍使用 `visual-image-studio.*` 前缀。请不要在集成中把这些内部兼容名替换为公开品牌。

## 开放源代码与技术归属

Jia Huatu v1 不是任何单一 GitHub 项目的 fork。当前 Git 历史与源码审计未发现从特定第三方仓库复制或移植的业务代码；构图文档、确定性 SVG 渲染、工作流状态机、Artifact Store、Revision DAG 和版本暗房均为本项目实现。

项目通过包管理器直接使用下列开放源代码技术：MCP TypeScript SDK 与 MCP Apps SDK（MCP 工具、资源和嵌入式 UI 通信）、Fabric.js（可交互批注画布）、Zod（输入与 Schema 校验）、TypeScript、esbuild 和 Vitest。HTML、SVG、Canvas 与 Web APIs 属于开放标准；Codex 和宿主 `image_gen` 是外部执行环境，不作为本仓库代码或依赖分发。

各项目链接、实际锁定版本、用途、许可证及“借鉴 API / 架构”和“复制代码”的边界，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本项目许可证不覆盖第三方组件；第三方组件继续服从各自许可证。

## 隐私与本地优先

项目快照、事件、批注、Mask 和图片制品默认写入宿主提供的本地数据目录；项目 JSON 不内嵌大段 base64。路径会 canonicalize，导入时校验真实 MIME、大小和内容哈希。除非用户另行操作，数据不会自动上传或发布。

## 限制

- 本仓库不直接调用图像模型；可用模型、额度和结果引用方式由宿主决定。
- 生成/返修的真实媒体仍需重新打开检查，并由用户确认后才算完成。
- Codex Desktop 的 MCP Apps 兼容性和 image_gen 的稳定 Artifact 交接需要在目标宿主上实测。

架构与状态边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
