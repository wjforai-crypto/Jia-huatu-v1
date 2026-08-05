import type { CompositionPreviewInput, CompositionPreviewOptions } from "./types.js";

const DEFAULT_TITLE = "构图预演";

/**
 * Strip executable and remote SVG surface area before inserting an artifact in
 * the DOM.  The fixed renderer currently emits a foreignObject for notes; it
 * is intentionally removed here because arbitrary HTML in a model-provided
 * SVG is not part of the preview contract.
 */
export function sanitizeCompositionSvg(svg: string): string {
  const source = svg.trim();
  if (!source || !/^<svg(?:\s|>)/i.test(source)) return "";

  if (typeof DOMParser !== "undefined" && typeof XMLSerializer !== "undefined") {
    try {
      const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
      const root = parsed.documentElement;
      if (!root || root.localName.toLowerCase() !== "svg") return "";
      for (const element of Array.from(root.querySelectorAll("script,foreignObject,iframe,object,embed,style,link"))) {
        element.remove();
      }
      for (const element of Array.from(root.querySelectorAll("*"))) {
        for (const attribute of Array.from(element.attributes)) {
          const name = attribute.name.toLowerCase();
          const value = attribute.value.trim().toLowerCase();
          if (name.startsWith("on") || name === "style" || name === "href" || name === "xlink:href") {
            element.removeAttribute(attribute.name);
          } else if (value.includes("javascript:") || value.includes("data:text/html") || value.includes("vbscript:")) {
            element.removeAttribute(attribute.name);
          }
        }
      }
      return new XMLSerializer().serializeToString(root);
    } catch {
      // Fall through to the conservative regex sanitizer for headless tests.
    }
  }

  return source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<\/?(?:script|foreignObject|iframe|object|embed|style|link)\b[^>]*>/gi, "")
    .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(?:href|xlink:href)\s*=\s*(?:"[^"]*(?:javascript:|data:text\/html)[^"]*"|'[^']*(?:javascript:|data:text\/html)[^']*'|[^\s>]+)/gi, "")
    .replace(/\b(?:javascript|vbscript):/gi, "");
}

export interface CompositionPreviewController {
  readonly element: HTMLElement;
  update(input: CompositionPreviewInput): void;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function addStyle(root: HTMLElement): void {
  root.setAttribute("data-visual-image-studio", "composition-preview");
  root.style.cssText = [
    "display:grid",
    "grid-template-columns:minmax(0,1.7fr) minmax(240px,.8fr)",
    "gap:20px",
    "background:#11181f",
    "color:#f1eee7",
    "border:1px solid rgba(226,219,205,.14)",
    "border-radius:18px",
    "padding:18px",
    "font-family:'Microsoft YaHei','Noto Sans SC',sans-serif",
    "box-shadow:0 16px 48px rgba(0,0,0,.32)",
  ].join(";");
}

export function mountCompositionPreview(options: CompositionPreviewOptions): CompositionPreviewController {
  const root = el("section", "vis-composition-preview");
  addStyle(root);
  const stage = el("div", "vis-composition-stage");
  stage.style.cssText = "min-height:360px;display:flex;align-items:center;justify-content:center;background:#0a0f13;border-radius:14px;overflow:auto;padding:10px";
  const svgHost = el("div", "vis-composition-svg");
  svgHost.style.cssText = "width:100%;display:flex;justify-content:center;align-items:center";
  stage.append(svgHost);
  const side = el("aside", "vis-composition-side");
  side.style.cssText = "display:flex;flex-direction:column;gap:14px;min-width:0;padding:4px 2px";
  const eyebrow = el("div");
  eyebrow.style.cssText = "font-size:11px;letter-spacing:.14em;color:#d8a56a;text-transform:uppercase";
  const title = el("h2");
  title.style.cssText = "margin:0;font:600 21px/1.3 Georgia,'Noto Serif SC',serif";
  const trust = el("div");
  trust.style.cssText = "padding:9px 11px;border:1px solid rgba(216,165,106,.28);border-radius:10px;background:rgba(216,165,106,.07);color:#ddc5a2;font-size:12px;line-height:1.5";
  const notesHeading = el("h3");
  notesHeading.textContent = "导演说明";
  notesHeading.style.cssText = "margin:2px 0 -6px;font-size:14px;color:#d9e3e6";
  const notes = el("ul");
  notes.style.cssText = "margin:0;padding-left:20px;color:#aab9bf;font-size:13px;line-height:1.7";
  const revise = el("textarea");
  revise.rows = 3;
  revise.placeholder = "需要调整的构图、镜头或留白…";
  revise.setAttribute("aria-label", "构图修改说明");
  revise.style.cssText = "resize:vertical;width:100%;box-sizing:border-box;background:#0b1116;color:#eef2f2;border:1px solid rgba(226,219,205,.18);border-radius:10px;padding:10px;font:13px/1.55 inherit";
  const actions = el("div");
  actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
  const reviseButton = el("button");
  reviseButton.type = "button";
  reviseButton.textContent = "带说明修改";
  const approveButton = el("button");
  approveButton.type = "button";
  approveButton.textContent = "确认构图，进入生图";
  for (const button of [reviseButton, approveButton]) {
    button.style.cssText = "border:1px solid rgba(226,219,205,.24);border-radius:9px;padding:9px 12px;background:#1c2a31;color:#eef2f2;cursor:pointer;font:600 12px inherit";
  }
  approveButton.style.background = "#b9783f";
  approveButton.style.borderColor = "#d8a56a";
  const status = el("div");
  status.setAttribute("role", "status");
  status.style.cssText = "min-height:18px;color:#93a6ad;font-size:12px";
  actions.append(reviseButton, approveButton);
  side.append(eyebrow, title, trust, notesHeading, notes, revise, actions, status);
  root.append(stage, side);
  options.mount.replaceChildren(root);

  const update = (input: CompositionPreviewInput): void => {
    const clean = sanitizeCompositionSvg(input.svg);
    svgHost.replaceChildren();
    if (clean) {
      // The string has gone through the sanitizer above.  It is still marked
      // as an artifact in the UI so users do not mistake it for a generated
      // image.
      svgHost.innerHTML = clean;
      const rendered = svgHost.querySelector("svg");
      if (rendered) {
        rendered.setAttribute("aria-label", input.title?.trim() || DEFAULT_TITLE);
        rendered.style.maxWidth = "100%";
        rendered.style.height = "auto";
        rendered.style.display = "block";
      }
    } else {
      const empty = el("div");
      empty.textContent = "暂时没有可显示的构图 Artifact。";
      empty.style.cssText = "padding:46px 20px;color:#8c9aa0;text-align:center";
      svgHost.append(empty);
    }
    title.textContent = input.title?.trim() || DEFAULT_TITLE;
    eyebrow.textContent = input.aspectRatio ? `构图预演 · ${input.aspectRatio}` : "构图预演";
    trust.textContent = input.artifactTrust === "trusted"
      ? `可信 Artifact${input.rendererVersion ? ` · Renderer ${input.rendererVersion}` : ""}。此处仅供构图确认，不是正式图片。`
      : `已净化 SVG Artifact${input.rendererVersion ? ` · Renderer ${input.rendererVersion}` : ""}。脚本、外部链接和嵌入 HTML 已禁用。`;
    notes.replaceChildren();
    const directorNotes = input.directorNotes?.filter(Boolean) ?? [];
    if (!directorNotes.length) {
      const item = el("li");
      item.textContent = "暂无额外说明，请结合画面检查主体、镜头、光线与留白。";
      notes.append(item);
    } else {
      for (const note of directorNotes) {
        const item = el("li");
        item.textContent = note;
        notes.append(item);
      }
    }
  };

  reviseButton.addEventListener("click", () => {
    const instruction = revise.value.trim();
    if (!instruction) {
      status.textContent = "请先写下希望调整的构图细节。";
      revise.focus();
      return;
    }
    status.textContent = "已提交构图修改请求，等待宿主处理。";
    options.onRevise?.(instruction);
    if (options.bridge) void options.bridge.sendIntent({ type: "revise-composition", instruction });
  });
  approveButton.addEventListener("click", () => {
    status.textContent = "已确认构图，等待宿主创建生图 Effect。";
    options.onApprove?.();
    if (options.bridge) void options.bridge.sendIntent({ type: "approve-composition" });
  });
  update(options.input);

  return {
    element: root,
    update,
    destroy: () => root.remove(),
  };
}

export class CompositionPreviewPanel {
  readonly controller: CompositionPreviewController;

  constructor(options: CompositionPreviewOptions) {
    this.controller = mountCompositionPreview(options);
  }

  update(input: CompositionPreviewInput): void {
    this.controller.update(input);
  }

  destroy(): void {
    this.controller.destroy();
  }
}
