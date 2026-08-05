export type AnnotationMode = "modify" | "preserve";
export type AnnotationKind = "rect" | "ellipse" | "lasso" | "brush" | "arrow" | "text" | "crop" | "outpaint";

export interface Bounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface AnnotationInput {
  id: string;
  kind: AnnotationKind;
  mode: AnnotationMode;
  instruction: string;
  bounds: Bounds;
  fabricJson?: Record<string, unknown>;
}

export interface NormalizedAnnotation extends AnnotationInput {
  normalizedBounds: { x: number; y: number; width: number; height: number };
}

export interface EditPromptInput {
  globalInstruction?: string;
  annotations: NormalizedAnnotation[];
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;
const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Number.isFinite(value) ? value : 0));

export function normalizeAnnotations(
  annotations: AnnotationInput[],
  canvas: { width: number; height: number },
): NormalizedAnnotation[] {
  if (canvas.width <= 0 || canvas.height <= 0) throw new Error("Canvas dimensions must be positive.");
  return annotations.map((annotation) => {
    const left = clamp(annotation.bounds.left, canvas.width);
    const top = clamp(annotation.bounds.top, canvas.height);
    const width = clamp(annotation.bounds.width, canvas.width - left);
    const height = clamp(annotation.bounds.height, canvas.height - top);
    return {
      ...annotation,
      instruction: annotation.instruction.trim(),
      bounds: { left, top, width, height },
      normalizedBounds: {
        x: round(left / canvas.width),
        y: round(top / canvas.height),
        width: round(width / canvas.width),
        height: round(height / canvas.height),
      },
    };
  });
}

function describeRegion(annotation: NormalizedAnnotation, index: number): string {
  const bounds = annotation.normalizedBounds;
  const position = `x=${bounds.x.toFixed(3)}, y=${bounds.y.toFixed(3)}, w=${bounds.width.toFixed(3)}, h=${bounds.height.toFixed(3)}`;
  return `${index + 1}. ${annotation.kind} 区域（${position}）：${annotation.instruction || "按批注图所示处理"}`;
}

export function buildEditPrompt(input: EditPromptInput): string {
  const modify = input.annotations.filter((annotation) => annotation.mode === "modify");
  const preserve = input.annotations.filter((annotation) => annotation.mode === "preserve");
  const sections = [
    "这是一次基于区域批注的精确修图。只修改明确标注为【修改】的区域。",
    input.globalInstruction?.trim() ? `全局要求：${input.globalInstruction.trim()}` : "全局要求：保持原图的构图、人物身份、镜头、光线和整体风格。",
    modify.length ? `【修改区域】\n${modify.map(describeRegion).join("\n")}` : "【修改区域】没有有效修改区域，请不要改变图像。",
    preserve.length ? `【保护区域】\n${preserve.map(describeRegion).join("\n")}` : "【保护区域】未单独标注，仍需保护所有未修改区域。",
    "批注图中的彩色框、套索、箭头、编号和文字只是修改说明，不属于成品内容，成品中必须全部移除。",
    "其他未标注区域保持不变；不要重新设计整张图，不要改变人物身份，不要增加无关文字、标志或水印。",
  ];
  return sections.join("\n\n");
}

// Re-export the browser-independent review compiler alongside the legacy
// Fabric-oriented helpers above. This keeps the early API working while making
// the new AnnotationDocument and EditEffect seams available to the kernel.
export {
  ANNOTATION_SCHEMA_VERSION,
  normalizeAnnotationDocument,
  createAnnotationDocument,
  pixelsToNormalized,
  normalizedToPixels,
  validateAnnotationDocument,
  assertValidAnnotationDocument,
  assertAnnotationDocument,
  deriveReviewArtifacts,
  deriveMasks,
  deriveChangeMask,
  derivePreserveMask,
  deriveAnnotationOverlay,
  compileEditEffect,
  compileEditPrompt,
} from "../review/index.js";
export type {
  AnnotationDocument,
  AnnotationDocumentInput,
  AnnotationSourceImage,
  AnnotationValidationIssue,
  AnnotationValidationResult,
  AnnotationOverlayDescriptor,
  DerivedReviewArtifacts,
  EditEffect,
  EditEffectOptions,
  EditExecutionMode,
  NormalizedBounds,
  Point,
  VectorMaskDescriptor,
  VectorMaskRegion,
} from "../review/index.js";
