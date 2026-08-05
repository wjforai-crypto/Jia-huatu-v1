export type AspectRatio = "1:1" | "3:4" | "4:5" | "16:9" | "9:16";

export interface SubjectInput {
  label: string;
  role?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pose?: string;
  emphasis?: "primary" | "secondary" | "supporting";
}

export interface LayerInput {
  kind: "background" | "midground" | "foreground";
  label: string;
  description?: string;
  depth?: number;
}

export interface TextZoneInput {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  alignment?: "left" | "center" | "right";
}

export interface CompositionSpecInput {
  prompt: string;
  title?: string;
  aspectRatio?: AspectRatio;
  camera?: string;
  visualCenter?: string;
  lighting?: string;
  palette?: string[];
  style?: string[];
  meaning?: string[];
  negativeConstraints?: string[];
  subjects?: SubjectInput[];
  layers?: LayerInput[];
  textZones?: TextZoneInput[];
  notes?: string[];
}

export interface NormalizedSubject extends Required<Omit<SubjectInput, "pose">> {
  pose: string;
}

export interface NormalizedLayer extends Required<LayerInput> {}

export interface NormalizedTextZone extends Required<TextZoneInput> {}

export interface CompositionSpec {
  prompt: string;
  title: string;
  aspectRatio: AspectRatio;
  width: number;
  height: number;
  camera: string;
  visualCenter: string;
  lighting: string;
  palette: string[];
  style: string[];
  meaning: string[];
  negativeConstraints: string[];
  subjects: NormalizedSubject[];
  layers: NormalizedLayer[];
  textZones: NormalizedTextZone[];
  notes: string[];
}

const dimensions: Record<AspectRatio, [number, number]> = {
  "1:1": [1080, 1080],
  "3:4": [900, 1200],
  "4:5": [960, 1200],
  "16:9": [1600, 900],
  "9:16": [900, 1600],
};

const defaults: LayerInput[] = [
  { kind: "background", label: "环境与氛围", description: "建立时间、地点和整体情绪", depth: 0.18 },
  { kind: "midground", label: "主体叙事层", description: "承载人物、物体和主要动作", depth: 0.52 },
  { kind: "foreground", label: "视觉引导层", description: "通过遮挡、虚化或线条引导视线", depth: 0.84 },
];

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
const compact = (values: string[] | undefined, fallback: string[]) => {
  const result = (values ?? []).map((value) => value.trim()).filter(Boolean);
  return result.length ? result.slice(0, 8) : fallback;
};

export function normalizeCompositionSpec(input: CompositionSpecInput): CompositionSpec {
  const aspectRatio = input.aspectRatio ?? "3:4";
  const [width, height] = dimensions[aspectRatio];
  const subjects = (input.subjects ?? []).slice(0, 10).map((subject) => {
    const x = clamp(subject.x);
    const y = clamp(subject.y);
    return {
      label: subject.label.trim() || "未命名主体",
      role: subject.role?.trim() || "叙事元素",
      x,
      y,
      width: clamp(subject.width, 0.04, 1 - x),
      height: clamp(subject.height, 0.04, 1 - y),
      pose: subject.pose?.trim() || "姿态待确认",
      emphasis: subject.emphasis ?? "primary",
    } satisfies NormalizedSubject;
  });

  const layers = (input.layers?.length ? input.layers : defaults).slice(0, 6).map((layer, index) => ({
    kind: layer.kind,
    label: layer.label.trim() || `${layer.kind} layer`,
    description: layer.description?.trim() || "待补充视觉作用",
    depth: clamp(layer.depth ?? (index + 1) / 4),
  }));

  const textZones = (input.textZones ?? []).slice(0, 6).map((zone) => {
    const x = clamp(zone.x);
    const y = clamp(zone.y);
    return {
      label: zone.label.trim() || "文字留白区",
      x,
      y,
      width: clamp(zone.width, 0.04, 1 - x),
      height: clamp(zone.height, 0.04, 1 - y),
      alignment: zone.alignment ?? "left",
    } satisfies NormalizedTextZone;
  });

  return {
    prompt: input.prompt.trim(),
    title: input.title?.trim() || "构图预演",
    aspectRatio,
    width,
    height,
    camera: input.camera?.trim() || "平视中景，镜头关系待确认",
    visualCenter: input.visualCenter?.trim() || subjects[0]?.label || "画面中心区域",
    lighting: input.lighting?.trim() || "柔和侧光，保留主体轮廓",
    palette: compact(input.palette, ["#D8A56A", "#26384A", "#ECE6DC"]),
    style: compact(input.style, ["克制", "编辑感", "真实光影"]),
    meaning: compact(input.meaning, ["清晰表达主体与环境的关系"]),
    negativeConstraints: compact(input.negativeConstraints, ["避免无关元素抢夺视觉中心"]),
    subjects,
    layers,
    textZones,
    notes: compact(input.notes, []),
  };
}

const escapeXml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character] ?? character);

const truncate = (value: string, limit: number) => value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

export function renderCompositionSvg(spec: CompositionSpec): string {
  const { width, height } = spec;
  const margin = Math.max(28, Math.round(width * 0.035));
  const panelWidth = Math.min(Math.round(width * 0.29), 330);
  const stageX = margin;
  const stageY = margin + 78;
  const stageWidth = width - panelWidth - margin * 3;
  const stageHeight = height - stageY - margin;
  const primary = spec.palette[0] ?? "#D8A56A";
  const ink = spec.palette[1] ?? "#26384A";
  const paper = spec.palette[2] ?? "#ECE6DC";

  const subjectMarkup = spec.subjects.map((subject, index) => {
    const x = stageX + subject.x * stageWidth;
    const y = stageY + subject.y * stageHeight;
    const w = subject.width * stageWidth;
    const h = subject.height * stageHeight;
    const stroke = subject.emphasis === "primary" ? primary : "#8DA0A8";
    return `<g data-region="subject-${index + 1}">
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(26, w * 0.08).toFixed(1)}" fill="${escapeXml(stroke)}" fill-opacity="0.10" stroke="${escapeXml(stroke)}" stroke-width="3"/>
      <circle cx="${(x + w * 0.5).toFixed(1)}" cy="${(y + h * 0.22).toFixed(1)}" r="${Math.max(10, Math.min(w, h) * 0.1).toFixed(1)}" fill="${escapeXml(stroke)}" fill-opacity="0.28"/>
      <path d="M ${(x + w * 0.5).toFixed(1)} ${(y + h * 0.32).toFixed(1)} L ${(x + w * 0.5).toFixed(1)} ${(y + h * 0.72).toFixed(1)}" stroke="${escapeXml(stroke)}" stroke-width="${Math.max(5, w * 0.035).toFixed(1)}" stroke-linecap="round" opacity="0.38"/>
      <rect x="${(x + 10).toFixed(1)}" y="${(y + h - 42).toFixed(1)}" width="${Math.max(80, w - 20).toFixed(1)}" height="32" rx="16" fill="#101820" fill-opacity="0.78"/>
      <text x="${(x + 22).toFixed(1)}" y="${(y + h - 20).toFixed(1)}" fill="#fff" font-size="16" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">${escapeXml(truncate(subject.label, 14))}</text>
    </g>`;
  }).join("\n");

  const textZoneMarkup = spec.textZones.map((zone, index) => {
    const x = stageX + zone.x * stageWidth;
    const y = stageY + zone.y * stageHeight;
    const w = zone.width * stageWidth;
    const h = zone.height * stageHeight;
    return `<g data-region="text-zone-${index + 1}">
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="12" fill="#fff" fill-opacity="0.06" stroke="#fff" stroke-opacity="0.65" stroke-width="2" stroke-dasharray="10 8"/>
      <text x="${(x + 12).toFixed(1)}" y="${(y + 26).toFixed(1)}" fill="#fff" font-size="15" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">${escapeXml(zone.label)}</text>
    </g>`;
  }).join("\n");

  const layerMarkup = spec.layers.map((layer, index) => {
    const y = stageY + stageHeight * (0.08 + layer.depth * 0.78);
    return `<g opacity="${(0.24 + index * 0.08).toFixed(2)}">
      <path d="M ${stageX} ${y.toFixed(1)} C ${(stageX + stageWidth * 0.28).toFixed(1)} ${(y - 48).toFixed(1)}, ${(stageX + stageWidth * 0.68).toFixed(1)} ${(y + 42).toFixed(1)}, ${(stageX + stageWidth).toFixed(1)} ${(y - 8).toFixed(1)} L ${(stageX + stageWidth).toFixed(1)} ${(stageY + stageHeight).toFixed(1)} L ${stageX} ${(stageY + stageHeight).toFixed(1)} Z" fill="${escapeXml(index === 1 ? primary : paper)}"/>
    </g>`;
  }).join("\n");

  const panelX = stageX + stageWidth + margin;
  const meaning = spec.meaning.slice(0, 3).map((item, i) => `<text x="${panelX}" y="${stageY + 276 + i * 34}" fill="#D8E1E5" font-size="17" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">${i + 1}. ${escapeXml(truncate(item, 18))}</text>`).join("\n");
  const styles = spec.style.slice(0, 4).map((item, i) => `<g transform="translate(${panelX + (i % 2) * (panelWidth * 0.5)},${stageY + 448 + Math.floor(i / 2) * 42})"><rect width="${panelWidth * 0.44}" height="30" rx="15" fill="#fff" fill-opacity="0.08"/><text x="12" y="21" fill="#EDF3F5" font-size="15" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">${escapeXml(truncate(item, 8))}</text></g>`).join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(spec.title)}">
  <defs>
    <linearGradient id="stage-bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${escapeXml(ink)}"/><stop offset="1" stop-color="#111A21"/></linearGradient>
    <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="0.72" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="table" tableValues="0 0.08"/></feComponentTransfer></filter>
    <clipPath id="stage-clip"><rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" rx="20"/></clipPath>
  </defs>
  <rect width="${width}" height="${height}" fill="#0B1116"/>
  <rect width="${width}" height="${height}" filter="url(#grain)" opacity="0.45"/>
  <text x="${margin}" y="${margin + 20}" fill="#F4F0E8" font-size="32" font-weight="700" font-family="'Noto Serif SC','Microsoft YaHei',serif">${escapeXml(spec.title)}</text>
  <text x="${width - margin}" y="${margin + 16}" text-anchor="end" fill="#8FA0A8" font-size="16" letter-spacing="2" font-family="sans-serif">COMPOSITION · ${spec.aspectRatio}</text>
  <g clip-path="url(#stage-clip)">
    <rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" fill="url(#stage-bg)"/>
    ${layerMarkup}
    <path d="M ${stageX + stageWidth / 2} ${stageY} V ${stageY + stageHeight} M ${stageX} ${stageY + stageHeight / 2} H ${stageX + stageWidth}" stroke="#fff" stroke-opacity="0.08"/>
    <path d="M ${stageX + stageWidth / 3} ${stageY} V ${stageY + stageHeight} M ${stageX + stageWidth * 2 / 3} ${stageY} V ${stageY + stageHeight} M ${stageX} ${stageY + stageHeight / 3} H ${stageX + stageWidth} M ${stageX} ${stageY + stageHeight * 2 / 3} H ${stageX + stageWidth}" stroke="#fff" stroke-opacity="0.12" stroke-dasharray="5 8"/>
    ${subjectMarkup}
    ${textZoneMarkup}
  </g>
  <rect x="${stageX}" y="${stageY}" width="${stageWidth}" height="${stageHeight}" rx="20" fill="none" stroke="#E9E3D8" stroke-opacity="0.32" stroke-width="2"/>
  <g>
    <text x="${panelX}" y="${stageY + 10}" fill="${escapeXml(primary)}" font-size="13" font-weight="700" letter-spacing="2" font-family="sans-serif">DIRECTOR'S BRIEF</text>
    <text x="${panelX}" y="${stageY + 54}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">镜头</text>
    <text x="${panelX}" y="${stageY + 84}" fill="#B9C7CD" font-size="16" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">${escapeXml(truncate(spec.camera, 20))}</text>
    <text x="${panelX}" y="${stageY + 126}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">视觉中心</text>
    <text x="${panelX}" y="${stageY + 156}" fill="#B9C7CD" font-size="16" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">${escapeXml(truncate(spec.visualCenter, 20))}</text>
    <text x="${panelX}" y="${stageY + 198}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">光线</text>
    <text x="${panelX}" y="${stageY + 228}" fill="#B9C7CD" font-size="16" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">${escapeXml(truncate(spec.lighting, 20))}</text>
    <text x="${panelX}" y="${stageY + 260}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">表达意义</text>
    ${meaning}
    <text x="${panelX}" y="${stageY + 414}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">风格锚点</text>
    ${styles}
    <line x1="${panelX}" x2="${panelX + panelWidth}" y1="${stageY + 558}" y2="${stageY + 558}" stroke="#fff" stroke-opacity="0.12"/>
    <text x="${panelX}" y="${stageY + 594}" fill="#F4F0E8" font-size="18" font-weight="700" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif">原始意图</text>
    <foreignObject x="${panelX}" y="${stageY + 616}" width="${panelWidth}" height="${Math.max(120, stageHeight - 630)}"><div xmlns="http://www.w3.org/1999/xhtml" style="color:#9FAFB6;font:15px/1.75 'Noto Sans SC','Microsoft YaHei',sans-serif;word-break:break-all">${escapeXml(truncate(spec.prompt, 180))}</div></foreignObject>
  </g>
</svg>`;
}

export function buildGenerationPrompt(spec: CompositionSpec): string {
  const subjects = spec.subjects.map((subject, index) => `${index + 1}. ${subject.label}：${subject.role}，位置(${subject.x.toFixed(2)},${subject.y.toFixed(2)})，画面占比${subject.width.toFixed(2)}×${subject.height.toFixed(2)}，${subject.pose}`).join("\n");
  const textZones = spec.textZones.map((zone) => `${zone.label}位于(${zone.x.toFixed(2)},${zone.y.toFixed(2)})，占比${zone.width.toFixed(2)}×${zone.height.toFixed(2)}`).join("；");
  return [
    spec.prompt,
    `画幅：${spec.aspectRatio}。镜头：${spec.camera}。视觉中心：${spec.visualCenter}。`,
    `主体构图：\n${subjects || "按原始意图建立清晰主体。"}`,
    `层次：${spec.layers.map((layer) => `${layer.label}（${layer.description}）`).join("；")}。`,
    `光线：${spec.lighting}。色彩：${spec.palette.join("、")}。风格：${spec.style.join("、")}。`,
    `表达目标：${spec.meaning.join("；")}。`,
    textZones ? `文字与留白：${textZones}。这些区域只保留空间，不要自行生成乱码文字。` : "不要自行添加无关文字或水印。",
    `负面约束：${spec.negativeConstraints.join("；")}。`,
    "严格保持上述空间关系和视觉层级，但输出应是一张完整自然的成品图，不要出现构图框、辅助线、标签或批注。",
  ].join("\n");
}

// The original preview helpers remain source-compatible for early callers. The
// versioned implementation lives in the composition module and is re-exported
// here so adapters that still import `core/composition` can opt into it.
export {
  COMPOSITION_SCHEMA_VERSION,
  COMPOSITION_RENDERER_VERSION,
  createCompositionDocument,
  normalizeCompositionDocument,
  validateCompositionDocument,
  assertValidCompositionDocument,
  assertCompositionDocument,
  renderComposition,
  renderCompositionDocumentSvg,
  compileGenerationEffect,
  compileGenerationPrompt,
} from "../composition/index.js";
export type {
  CompositionDocument,
  CompositionDocumentInput,
  CompositionValidationIssue,
  CompositionValidationResult,
  GenerationEffect,
  GenerationEffectOptions,
  RenderedComposition,
} from "../composition/index.js";
