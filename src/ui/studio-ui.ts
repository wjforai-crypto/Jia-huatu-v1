import { mountCompositionPreview, type CompositionPreviewController } from "./composition-preview.js";
import { mountReviewCanvas, type ReviewCanvasController } from "./review-canvas.js";
import { serializeAnnotationDocument } from "./annotation-document.js";
import type { HostBridge, StudioUiOptions, StudioUiSnapshot } from "./types.js";

const styleText = `
[data-visual-image-studio="shell"]{--vis-ink:#e7eeef;--vis-muted:#8fa0a8;--vis-brass:#d8a56a;--vis-bg:#0b1116;color:var(--vis-ink);background:radial-gradient(circle at 12% 0%,#1d2a30 0,#10181d 37%,#0b1116 100%);font-family:"Microsoft YaHei","Noto Sans SC",sans-serif;box-sizing:border-box}
[data-visual-image-studio="shell"] *{box-sizing:border-box}
[data-visual-image-studio="shell"] button:focus-visible,[data-visual-image-studio="shell"] textarea:focus-visible,[data-visual-image-studio="shell"] input:focus-visible{outline:2px solid var(--vis-brass);outline-offset:2px}
[data-visual-image-studio="shell"] .vis-shell-header{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;padding:18px 20px 12px}
[data-visual-image-studio="shell"] .vis-shell-kicker{font-size:11px;letter-spacing:.17em;color:var(--vis-brass);text-transform:uppercase}
[data-visual-image-studio="shell"] .vis-shell-title{margin:4px 0 0;font:600 clamp(22px,3vw,32px)/1.2 Georgia,"Noto Serif SC",serif;letter-spacing:.01em}
[data-visual-image-studio="shell"] .vis-shell-status{max-width:330px;color:var(--vis-muted);font-size:12px;line-height:1.55;text-align:right}
[data-visual-image-studio="shell"] .vis-shell-section{padding:0 20px 20px}
[data-visual-image-studio="shell"] .vis-shell-empty{padding:38px 24px;background:#11181f;border:1px solid rgba(226,219,205,.14);border-radius:16px;color:var(--vis-muted);font-size:13px;line-height:1.7}
@media (max-width:760px){[data-visual-image-studio="shell"] .vis-shell-header{flex-direction:column;padding:14px}.vis-shell-section{padding:0 14px 14px}.vis-shell-status{text-align:left;max-width:none}}
@media (max-width:760px){[data-visual-image-studio="review-canvas"]{grid-template-columns:1fr!important;grid-template-rows:auto minmax(280px,1fr) auto auto!important}.vis-review-canvas aside{grid-column:1}}
`;

function ensureStyles(): void {
  if (typeof document === "undefined" || document.getElementById("visual-image-studio-ui-style")) return;
  const style = document.createElement("style");
  style.id = "visual-image-studio-ui-style";
  style.textContent = styleText;
  document.head.append(style);
}

export interface StudioUiController {
  readonly element: HTMLElement;
  update(snapshot: StudioUiSnapshot): void;
  destroy(): void;
}

function makeEmpty(message: string): HTMLElement {
  const empty = document.createElement("div");
  empty.className = "vis-shell-empty";
  empty.textContent = message;
  return empty;
}

export function mountStudioUi(options: StudioUiOptions): StudioUiController {
  ensureStyles();
  const root = document.createElement("main");
  root.setAttribute("data-visual-image-studio", "shell");
  root.setAttribute("aria-label", "Jia Huatu v1 导演灯箱与编辑暗房");
  root.style.cssText = "min-height:100%;width:100%;max-width:1360px;margin:0 auto;padding-bottom:24px";
  const header = document.createElement("header");
  header.className = "vis-shell-header";
  const titleWrap = document.createElement("div");
  const kicker = document.createElement("div");
  kicker.className = "vis-shell-kicker";
  kicker.textContent = "JIA HUATU V1 · DIRECTOR'S LIGHTBOX";
  const title = document.createElement("h1");
  title.className = "vis-shell-title";
  title.textContent = "Jia Huatu v1 · 导演灯箱 / 编辑暗房";
  titleWrap.append(kicker, title);
  const status = document.createElement("div");
  status.className = "vis-shell-status";
  status.setAttribute("role", "status");
  header.append(titleWrap, status);
  const compositionSection = document.createElement("section");
  compositionSection.className = "vis-shell-section";
  const reviewSection = document.createElement("section");
  reviewSection.className = "vis-shell-section";
  root.append(header, compositionSection, reviewSection);
  options.mount.replaceChildren(root);

  let composition: CompositionPreviewController | undefined;
  let review: ReviewCanvasController | undefined;
  let unsubscribe: (() => void) | undefined;

  const update = (snapshot: StudioUiSnapshot): void => {
    title.textContent = snapshot.projectTitle?.trim() || "Jia Huatu v1 · 导演灯箱 / 编辑暗房";
    status.textContent = snapshot.phase ? `项目 ${snapshot.projectId ?? "未命名"} · 当前阶段：${snapshot.phase}` : "构图预演与正式图片审图分开进行。";
    if (snapshot.composition) {
      if (!composition) {
        composition = mountCompositionPreview({
          mount: compositionSection,
          input: snapshot.composition,
          bridge: options.bridge,
        });
      } else composition.update(snapshot.composition);
    } else {
      composition?.destroy();
      composition = undefined;
      compositionSection.replaceChildren(makeEmpty("等待宿主提供可信构图 Artifact。SVG 预演只能用于确认构图，不代表正式图片已生成。"));
    }
    if (snapshot.image) {
      if (!review) {
        review = mountReviewCanvas({
          mount: reviewSection,
          image: snapshot.image,
          bridge: options.bridge,
          ...(snapshot.review ? { initialDocument: snapshot.review } : {}),
          ...(snapshot.revisions ? { revisions: snapshot.revisions } : {}),
        });
      } else if (snapshot.review && snapshot.review.sourceImage.revisionId !== review.getDocument().sourceImage.revisionId) {
        // A new source revision belongs to the host; re-create only the view,
        // while preserving no domain state in this shell.
        review.destroy();
        review = mountReviewCanvas({
          mount: reviewSection,
          image: snapshot.image,
          initialDocument: snapshot.review,
          bridge: options.bridge,
          ...(snapshot.revisions ? { revisions: snapshot.revisions } : {}),
        });
      } else if (snapshot.review && serializeAnnotationDocument(snapshot.review) !== serializeAnnotationDocument(review.getDocument())) {
        // Host snapshots remain authoritative even when the source revision
        // is unchanged (for example, after a restore intent).
        void review.setImage(snapshot.image, snapshot.review);
      }
      if (snapshot.revisions && review) review.updateRevisions(snapshot.revisions);
    } else {
      review?.destroy();
      review = undefined;
      reviewSection.replaceChildren(makeEmpty("正式图片 Artifact 尚未登记。请在构图确认后等待宿主完成生图，再进入编辑暗房。"));
    }
  };
  update(options.snapshot ?? {});
  unsubscribe = options.bridge.subscribe((snapshot) => update(snapshot));

  return {
    element: root,
    update,
    destroy: () => {
      unsubscribe?.();
      composition?.destroy();
      review?.destroy();
      root.remove();
    },
  };
}

export class StudioUi {
  readonly controller: StudioUiController;

  constructor(options: StudioUiOptions) {
    this.controller = mountStudioUi(options);
  }

  update(snapshot: StudioUiSnapshot): void { this.controller.update(snapshot); }
  destroy(): void { this.controller.destroy(); }
}

export type { HostBridge };
