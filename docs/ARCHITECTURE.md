# Visual Image Studio 架构设计

状态：架构冻结，功能开发暂停  
版本：Architecture v1  
日期：2026-08-05

## 1. 产品目标

Visual Image Studio 是一个面向 Codex 的视觉工作流插件，不是通用绘图软件。

它只解决一条完整链路：

1. 用户输入自然语言 Prompt。
2. Codex 自动把意图编译为结构化构图文档。
3. 固定渲染器生成 HTML/SVG 构图预演，解释主体、层次、镜头、光线、留白和表达意义。
4. 用户明确确认构图后，Codex 才调用 GPT Image 生成正式图片。
5. 正式图片进入审图画布，用户用矩形、套索、笔刷、箭头、文字和保护区指出修改要求。
6. 系统产生结构化编辑包，由 Codex 调用 GPT Image 返修。
7. 每次结果形成不可变版本，可比较、撤回和分支。

HTML、SVG、Prompt、占位文件都只是预演或指令，不能被系统报告为“图片已经生成”。正式图片和修改图必须作为真实媒体制品保存并重新打开检查。

## 2. 架构选择

评估过三种方向：

| 方向 | 优点 | 主要问题 | 结论 |
|---|---|---|---|
| 极小接口 | 三个入口，状态、版本和恢复高度集中 | `advance` 内部复杂，需要良好领域类型 | 采用为核心形态 |
| 默认路径优先 | 用户只说 Prompt，概念最少 | 容易把宿主编排写进 Skill | 采用其用户体验 |
| 最大扩展性 | 易增加渲染器、模型和远程执行 | 第一版会产生过多假想 Seam | 只吸收 Capability 与 Continuation |

最终方案是：

- `StudioKernel` 是深 Module，Interface 只有 `open / advance / read`。
- 状态机、构图、遮罩、版本、幂等、恢复和交接包全部隐藏在 Implementation 中。
- MCP Tools 是便于模型发现的薄 Adapter，但不得拥有领域状态或复制规则。
- MCP Apps、本地 Web、Headless 是三个真实 `StudioSurface` Adapter。
- GPT Image 不由 MCP Server 假装直接调用；它通过不可变 Effect/Continuation 交给 Codex Skill 调度。
- 第一版只有一个固定 SVG Renderer 和一个 Fabric.js 画布实现，因此不为它们提前建立公共 Seam。

## 3. 系统关系

```mermaid
flowchart TB
    U["用户：Prompt / 确认 / 圈选批注"]

    subgraph HOST["Codex 宿主"]
        S["visual-image-workflow Skill"]
        IG["内置 image_gen"]
    end

    subgraph PLUGIN["Visual Image Studio Plugin"]
        MT["MCP Tool Adapter"]
        K["StudioKernel\nopen / advance / read"]
        C["Composition Implementation\nSchema + 固定 SVG Renderer"]
        R["Review Implementation\nAnnotation + Mask + Overlay"]
        V["Revision Implementation\n状态机 + 版本图 + Effect"]
        P["ProjectRepository Interface"]
        FS["Filesystem Adapter"]
    end

    subgraph SURFACES["StudioSurface Seam"]
        MA["MCP Apps Adapter"]
        LW["Local Web Adapter"]
        HD["Headless Adapter"]
    end

    U --> S
    S --> MT
    MT --> K
    K --> C
    K --> R
    K --> V
    K --> P
    P --> FS
    K --> MA
    K --> LW
    K --> HD
    K -- "Generation/Edit Effect" --> S
    S --> IG
    IG -- "真实图片 Artifact" --> S
    S -- "CompleteEffect" --> MT
```

关键事实：画布 UI 只能保存和提交批注，不能直接调用 Codex 内置 `image_gen`。提交后由 Skill 读取 Effect，再调用宿主工具，并把真实结果登记回来。

## 4. 深 Module 与 Interface

### 4.1 StudioKernel

这是唯一拥有工作流真相的 Module。

```ts
interface StudioKernel {
  open(request: OpenRequest): Promise<StudioEnvelope>;
  advance(request: AdvanceRequest): Promise<StudioEnvelope>;
  read(request: ReadRequest): Promise<StudioReadModel>;
}
```

#### `open`

创建或恢复项目：

```ts
type OpenRequest =
  | { mode: "create"; brief: VisualBrief; commandId: string }
  | { mode: "resume"; projectId: string; atRevisionId?: string };
```

创建时只保存 Brief，并返回 `PlanComposition` Effect。Codex 使用当前对话模型产出 `CompositionDocument`，再以 `CompleteEffect` 回填。这样不需要额外 API Key，也不会让 MCP Server 私自调用模型。

#### `advance`

唯一状态修改入口：

```ts
interface AdvanceRequest {
  projectId: string;
  expectedProjectVersion: number;
  commandId: string;
  intent: StudioIntent;
}
```

`StudioIntent` 第一版只有：

- `CompleteEffect`
- `ReviseComposition`
- `ApproveComposition`
- `RecordImageArtifact`
- `SaveReview`
- `RequestImageEdit`
- `AcceptImageRevision`
- `RestoreRevision`
- `CreateBranch`

所有修改必须携带 `expectedProjectVersion`。旧画布或旧聊天窗口不能覆盖新状态。

#### `read`

只读获取当前状态、合法下一步、版本图、对比信息和可呈现制品。它不改变项目，不触发外部调用。

### 4.2 StudioEnvelope

```ts
interface StudioEnvelope {
  projectId: string;
  projectVersion: number;
  phase: StudioPhase;
  current: {
    compositionRevisionId?: string;
    imageRevisionId?: string;
  };
  artifacts: ArtifactRef[];
  next: NextStep;
  warnings: StudioWarning[];
}
```

`next` 是有限联合类型：

- `WaitForUser`
- `OpenStudioView`
- `PlanComposition`
- `GenerateImage`
- `EditImage`
- `Completed`

Skill 只需要读取 `next`，不自行猜测当前处于构图、生图还是返修阶段。

## 5. 领域文档

### 5.1 VisualBrief

保存用户原始意图，不被后续编译结果覆盖：

- 原始 Prompt
- 使用场景与受众
- 画幅和输出用途
- 参考图片
- 叙事情绪和表达目标
- 硬约束与负面约束

### 5.2 CompositionDocument

它是构图事实，不是自由 HTML：

- Schema 版本
- 画布比例与安全区
- 主体及归一化位置
- 前景、中景、背景
- 镜头、透视、视觉中心和动线
- 光线方向和色彩比例
- 标题、文案与留白区
- 每个元素承担的表达意义
- 必须保留和必须避免的内容

只有经过 Schema 和语义校验的文档才能进入固定 SVG Renderer。模型不能提交可执行 HTML 或脚本。

### 5.3 AnnotationDocument

它是可继续编辑的批注真相：

- 来源图片 Revision 与内容哈希
- 来源图片原始像素尺寸
- 归一化坐标和原图像素坐标
- 矩形、椭圆、多边形、自由路径、箭头、编号和文字
- `modify / preserve / comment / crop / outpaint` 语义
- 每个区域独立指令
- 全局指令

Mask 和批注预览图是从 `AnnotationDocument` 派生的 Artifact，不是项目真相。

### 5.4 ArtifactRef

项目 JSON 不保存大段 base64。所有图片、SVG、Mask、Overlay 和缩略图使用内容寻址：

```ts
interface ArtifactRef {
  id: string;
  sha256: string;
  mediaType: string;
  byteLength: number;
  width?: number;
  height?: number;
  localPath: string;
}
```

## 6. 状态机

```mermaid
stateDiagram-v2
    [*] --> BriefDraft
    BriefDraft --> PlanningComposition: PlanComposition
    PlanningComposition --> CompositionReady: CompleteEffect
    CompositionReady --> PlanningComposition: ReviseComposition
    CompositionReady --> CompositionApproved: 用户确认
    CompositionApproved --> GenerationPending: GenerateImage Effect
    GenerationPending --> ImageReady: RecordImageArtifact
    GenerationPending --> CompositionApproved: 外部生成失败
    ImageReady --> ReviewDraft: 打开并保存批注
    ReviewDraft --> EditPending: RequestImageEdit
    EditPending --> ImageReady: RecordImageArtifact 新子版本
    EditPending --> ReviewDraft: 外部编辑失败
    ImageReady --> Accepted: 用户接受
    Accepted --> ImageReady: 从历史版本创建分支
```

不允许跳过构图确认直接产生正式 `GenerateImage` Effect。后续如确实需要“快速模式”，必须作为显式项目策略，并在版本来源中留下记录。

## 7. Effect 与外部工具交接

外部调用采用两阶段提交：

1. `advance` 产生不可变 Effect。
2. Skill 调用宿主模型或 `image_gen`。
3. 工具成功后，Skill 通过 `CompleteEffect` 或 `RecordImageArtifact` 登记结果。
4. 登记成功后项目状态才推进。

### GenerationEffect

- 绑定已批准的 Composition Revision
- 编译后的生图 Prompt
- 原始 Brief
- SVG/PNG 预演引用
- 画幅、风格、负面约束
- Effect 哈希和幂等键

### EditEffect

- 绑定精确来源 Image Revision
- 原图 Artifact
- 结构化区域指令
- Annotation Overlay
- change mask 与 preserve mask
- 执行模式：`guided-overlay` 或 `exact-mask`
- 其他区域保持不变的强约束

Codex 内置工具若不支持显式 Mask，必须记录为 `guided-overlay`，不能报告为精确遮罩修图。未来配置直接 Images API 后，才增加 `exact-mask` Adapter。

## 8. 版本与持久化

运行时数据写入 `PLUGIN_DATA`，不能写进插件安装目录：

```text
visual-image-studio-data/
├─ projects/
│  └─ <project-id>/
│     ├─ snapshot.json
│     ├─ events.ndjson
│     └─ recovery/
├─ artifacts/
│  └─ sha256/<prefix>/<hash>.<ext>
├─ thumbnails/
└─ temp/
```

第一版采用：

- 文件系统 Artifact Store
- 追加事件日志
- 物化项目快照
- 原子临时写入后重命名
- 内存 Repository Adapter 用于测试

暂不引入 SQLite。只有跨项目检索、数千项目索引或并发查询成为真实需求时再增加 SQLite Adapter。

Revision 是不可变 DAG：

- 每个 Revision 有 `parentRevisionIds`。
- 接受或撤回只移动分支头，不删除历史。
- 相同图片内容按 SHA-256 去重。
- 第一版不做图片语义自动 Merge。

## 9. Adapter 与 Seam

### 9.1 StudioSurface Seam

存在三个真实 Adapter，所以该 Seam 成立：

1. `McpAppsSurfaceAdapter`：Codex/兼容宿主内嵌画布。
2. `LocalWebSurfaceAdapter`：仅监听 `127.0.0.1` 的浏览器回退。
3. `HeadlessSurfaceAdapter`：返回 SVG、JSON、Overlay、Mask 和文件路径。

固定降级顺序：`MCP Apps → Local Web → Headless`。

三者共享同一个 Studio UI 核心和 StudioKernel，不拥有独立工作流状态。

### 9.2 ProjectRepository Seam

- `FilesystemProjectRepositoryAdapter`：正式使用。
- `MemoryProjectRepositoryAdapter`：测试使用。

### 9.3 Codex Image Handoff

- 默认是 `AgentMediatedImageAdapter`：产生 Effect，由 Skill 调用内置 `image_gen`。
- 测试使用 `FakeImageAdapter`。
- 未来可增加 `OpenAIImagesAdapter`，但它需要独立 API Key、计费和上传隐私确认。

### 9.4 暂不建立的 Seam

- Fabric.js 画布：目前只有一个实现，保留为 UI 私有 Module。
- SVG Renderer：目前只有一个固定实现，保留为 Composition 私有 Module。
- 文件缩略图器：在出现第二种实现前不抽象。

## 10. MCP 工具映射

为兼顾模型可发现性与核心 Depth，MCP Adapter 暴露少量任务工具，但全部映射到 StudioKernel：

| MCP Tool | 映射 |
|---|---|
| `visual_project_open` | `StudioKernel.open` |
| `visual_project_advance` | `StudioKernel.advance` |
| `visual_project_read` | `StudioKernel.read` |
| `visual_studio_open` | 读取状态并返回 UI Resource |
| `visual_artifact_record` | `advance(RecordImageArtifact)` |

UI 内部保存草稿仍调用 `visual_project_advance`，不另建一套状态接口。

数据工具和 Render Tool 必须分离：前三个工具无 UI 也能工作，只有 `visual_studio_open` 绑定 `ui://` 资源。

## 11. Skill、MCP Server、UI 和 image_gen 的职责

### Skill

- 判断用户意图并调用 MCP 工具。
- 执行 `PlanComposition` Effect：使用当前模型生成结构化 CompositionDocument。
- 读取 `next`，调用内置 `image_gen`。
- 把工具返回的真实图片登记回项目。
- 不自行维护版本、不自行算 Mask、不猜来源图片。

### MCP Server

- 拥有 StudioKernel 和项目事实。
- 验证 Schema、顺序、版本、幂等和路径。
- 生成 SVG、Mask、Overlay 和 Effect。
- 提供无 UI 等价工具。
- 不直接调用 Codex 内置 `image_gen`。

### UI

- 呈现构图预演、审图画布和版本比较。
- 保存矢量批注、保护区和扩图边界。
- 通过桥接提交 Intent，并向 Codex 发一个很小的后续消息。
- 不拼最终修图 Prompt，不决定当前来源版本，不直接调用图像模型。

### image_gen

- 根据 GenerationEffect 生成图片。
- 根据 EditEffect 修改指定来源图片。
- 不拥有项目状态，也不能把输出默认视为已经保存或验收。

## 12. 安全与可靠性不变量

- 构图未经用户确认，不得产生正式生图 Effect。
- 用户确认和模型完成是两个不同事件，模型不能代替用户确认。
- `commandId` 和 Effect ID 必须幂等，重试不能重复生成或重复收费。
- Effect 绑定项目版本、输入 Revision 和哈希；过期结果不得写入新状态。
- 原图、批注层、change mask、preserve mask 永远分离。
- preserve 区域优先于 modify 区域；相减后为空则拒绝修图。
- SVG 只由固定 Renderer 生成，所有文本转义，不运行模型 HTML。
- 本地图片导入时校验真实 MIME、尺寸、像素上限和内容哈希。
- 所有路径必须 canonicalize，禁止路径穿越和任意目录写入。
- Local Web 只监听 loopback，使用短期会话令牌和严格 CSP。
- MCP stdio 的 stdout 只输出协议消息，诊断写入 stderr。
- 外部工具失败不推进项目状态；持久化失败不能显示为成功。
- 不自动上传、发布或删除用户图片。

## 13. 统一错误 Interface

```ts
interface StudioError {
  code: string;
  userMessage: string;
  retryable: boolean;
  statePreserved: boolean;
  recoveryAction?: string;
  details?: Record<string, unknown>;
}
```

第一版稳定错误码：

- `INPUT_INVALID`
- `ORDER_VIOLATION`
- `VERSION_CONFLICT`
- `REVISION_NOT_FOUND`
- `EFFECT_STALE`
- `EFFECT_RESULT_CONFLICT`
- `EFFECT_OUTPUT_INVALID`
- `MASK_INVALID`
- `SOURCE_ASSET_MISSING`
- `ARTIFACT_CORRUPT`
- `IMAGE_TOOL_FAILED`
- `CAPABILITY_UNAVAILABLE`
- `PERSISTENCE_FAILURE`
- `PROJECT_SCHEMA_UNSUPPORTED`

## 14. 建议代码结构

```text
visual-image-studio/
├─ .codex-plugin/plugin.json
├─ .mcp.json
├─ skills/
│  └─ visual-image-workflow/SKILL.md
├─ src/
│  ├─ studio-kernel/
│  │  ├─ interface/
│  │  └─ implementation/
│  │     ├─ workflow/
│  │     ├─ effects/
│  │     └─ policies/
│  ├─ composition/
│  │  ├─ schema/
│  │  ├─ compiler/
│  │  └─ renderer/
│  ├─ review/
│  │  ├─ annotation-document/
│  │  ├─ geometry/
│  │  ├─ masks/
│  │  └─ edit-packet/
│  ├─ revisions/
│  │  ├─ graph/
│  │  └─ events/
│  ├─ artifacts/
│  ├─ repository/
│  │  ├─ interface/
│  │  ├─ filesystem-adapter/
│  │  └─ memory-adapter/
│  ├─ adapters/
│  │  ├─ mcp/
│  │  ├─ local-web/
│  │  ├─ headless/
│  │  └─ agent-image-handoff/
│  └─ ui/
│     ├─ shared/
│     ├─ mcp-app/
│     └─ local-web/
├─ tests/
│  ├─ studio-interface/
│  ├─ adapter-contract/
│  ├─ golden-svg/
│  ├─ mask-fixtures/
│  ├─ recovery/
│  └─ host-smoke/
└─ docs/
   ├─ ARCHITECTURE.md
   ├─ ACCEPTANCE-GATES.md
   └─ RECOVERY.md
```

目录按知识和变化原因组织。状态只在 `studio-kernel`，几何只在 `review`，宿主差异只在 `adapters`，防止同一规则散落到 Skill、Server 和 UI。

## 15. 验收门槛

后续恢复开发时必须逐关通过：

### Gate A：核心 Interface

- 完整状态场景测试通过。
- 幂等、版本冲突、Effect 过期、失败恢复通过。
- 构图、图片、批注、Mask 和版本互不混淆。

### Gate B：构图预演

- 同一 `CompositionDocument + rendererVersion` 得到相同 SVG 哈希。
- SVG 无脚本、文本正确转义。
- 3:4、1:1、16:9、9:16 真实显示正常。
- 用户可以明确看懂主体、层次、镜头、光线、留白和表达意义。

### Gate C：审图画布

- 图片缩放后批注仍能映射回原图像素。
- 矩形、椭圆、套索、笔刷、箭头、文字和保护区可保存恢复。
- Overlay、change mask、preserve mask 与原图分离。
- 撤回、分支和前后对比正确。

### Gate D：宿主

- Codex Desktop 实测自定义 MCP App 是否能稳定呈现及请求全屏。
- 若失败，本地 Web 自动回退；本地 Web 失败仍有 Headless 输出。
- 工具无 UI 时仍能完成全部状态推进。

### Gate E：真实图片闭环

- 用内置 `image_gen` 完成一次构图确认后的真实生图。
- 插件能获得稳定本地路径或 Artifact 引用并登记。
- 完成至少一次圈选返修，并明确记录 `guided-overlay` 或 `exact-mask`。
- 每张结果重新打开检查，不把 Prompt、SVG 或占位文件当作图片。

### Gate F：插件交付

- 类型检查、测试、构建、插件验证全部通过。
- 新任务中能加载 Skill 和 MCP Tools。
- Windows 冷启动、异常退出恢复和路径含中文测试通过。
- 生成可安装包与用户说明。

## 16. 两个必须实测的外部风险

1. Codex Desktop 是否是完整的 MCP Apps 兼容宿主，能否稳定承载自定义全屏图片画布。
2. 内置 `image_gen` 生成结果是否提供稳定本地路径或 Artifact 引用，让插件无需把 base64 穿过模型上下文即可持久化。

第一个风险失败时，可无缝降级到 Local Web。第二个风险失败时，“生图后自动进入审图”必须增加一次本地导入，或者改用需要 API Key 的直接 Images Adapter。设计不能伪装已经消除了这个宿主限制。

## 17. 当前暂停点

已经完成：

- 个人插件骨架与个人 Marketplace 条目。
- 初始 TypeScript 工程与依赖。
- `composition`、`annotations`、`project-store` 三个早期核心文件。
- 5 个行为测试，最后一次运行全部通过。
- 本文 Architecture v1。

尚未完成，因此插件当前不可使用：

- StudioKernel 与正式状态机。
- MCP Server 和 MCP Tools。
- MCP Apps UI。
- Local Web 与 Headless Adapter。
- Fabric.js 审图画布。
- Mask、Overlay、版本 DAG 和 Artifact Store。
- Skill 与 image_gen 交接。
- 插件安装、宿主烟雾测试、真实生图/返修验收。

恢复开发时，先把现有早期文件迁移到本文目录与 Interface 下，再从 Gate A 开始；不能直接继续堆 UI。
