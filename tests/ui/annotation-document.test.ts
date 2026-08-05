import { describe, expect, it } from "vitest";
import {
  createAnnotationDocument,
  deserializeAnnotationDocument,
  denormalizeBounds,
  normalizeBounds,
  serializeAnnotationDocument,
} from "../../src/ui/annotation-document.js";
import {
  AnnotationSession,
  arrowHeadPoints,
  arrowPathFromPoints,
  buildAnnotationRenderPlan,
  transformAnnotationPoints,
} from "../../src/ui/review-canvas.js";

describe("Studio UI annotation document", () => {
  it("keeps the source image separate and serializes normalized geometry", () => {
    const source = { src: "data:image/png;base64,AA==", width: 800, height: 600, revisionId: "img-r1" };
    const bounds = normalizeBounds({ left: 120, top: 80, width: 260, height: 180 }, source);
    const document = createAnnotationDocument({
      sourceImage: source,
      annotations: [{
        id: "a2",
        kind: "rect",
        mode: "modify",
        instruction: "  修复手部  ",
        bounds,
        normalizedBounds: bounds.normalizedBounds,
      }],
      now: "2026-08-05T00:00:00.000Z",
    });

    expect(document.sourceImage).toEqual({ revisionId: "img-r1", width: 800, height: 600 });
    expect(document).not.toHaveProperty("src");
    expect(document.annotations[0]?.normalizedBounds).toEqual({ x: 0.15, y: 0.1333, width: 0.325, height: 0.3 });
    expect(document.annotations[0]?.instruction).toBe("修复手部");

    const restored = deserializeAnnotationDocument(serializeAnnotationDocument(document));
    expect(restored).toEqual(document);
  });

  it("clamps out-of-range bounds before converting back to pixels", () => {
    const normalized = normalizeBounds({ left: -12, top: 40, width: 900, height: 800 }, { width: 800, height: 600 });
    expect({ left: normalized.left, top: normalized.top, width: normalized.width, height: normalized.height }).toEqual({ left: 0, top: 40, width: 800, height: 560 });
    const restored = denormalizeBounds(normalized.normalizedBounds, { width: 800, height: 600 });
    expect(restored.left).toBeCloseTo(0, 1);
    expect(restored.top).toBeCloseTo(40, 1);
    expect(restored.width).toBeCloseTo(800, 1);
    expect(restored.height).toBeCloseTo(560, 1);
  });

  it("rebuilds a pure render plan when undo/redo changes document truth", () => {
    const image = { src: "data:image/png;base64,AA==", width: 400, height: 300, revisionId: "r1" };
    const session = new AnnotationSession(image);
    session.add({
      id: "arrow-1",
      kind: "arrow",
      mode: "modify",
      instruction: "point here",
      bounds: { left: 20, top: 30, width: 180, height: 90 },
      points: [{ x: 20, y: 30 }, { x: 200, y: 120 }],
    });
    expect(buildAnnotationRenderPlan(session.getDocument())).toHaveLength(1);
    expect(session.undo()).toBe(true);
    expect(buildAnnotationRenderPlan(session.getDocument())).toHaveLength(0);
    expect(session.redo()).toBe(true);
    expect(buildAnnotationRenderPlan(session.getDocument())[0]?.annotationId).toBe("arrow-1");
  });

  it("keeps every initial/setImage annotation in the render plan", () => {
    const image = { src: "data:image/png;base64,AA==", width: 200, height: 100, revisionId: "r1" };
    const initial = createAnnotationDocument({
      sourceImage: image,
      annotations: [
        { id: "rect-1", kind: "rect", mode: "modify", instruction: "a", bounds: { left: 1, top: 2, width: 20, height: 30 }, normalizedBounds: { x: 0, y: 0, width: 0, height: 0 } },
        { id: "text-1", kind: "text", mode: "comment", instruction: "note", bounds: { left: 40, top: 10, width: 60, height: 20 }, normalizedBounds: { x: 0, y: 0, width: 0, height: 0 } },
      ],
    });
    const session = new AnnotationSession(image, initial);
    expect(buildAnnotationRenderPlan(session.getDocument()).map((item) => item.annotationId)).toEqual(["rect-1", "text-1"]);
    session.setImage({ ...image, revisionId: "r2" }, initial);
    expect(buildAnnotationRenderPlan(session.getDocument()).map((item) => item.annotationId)).toEqual(["rect-1", "text-1"]);
  });

  it("uses both x/y values for diagonal arrow-head geometry", () => {
    const points = arrowHeadPoints({ x: 10, y: 20 }, { x: 110, y: 120 });
    expect(points.left.x).not.toBe(points.left.y);
    expect(points.right.x).not.toBe(points.right.y);
    const path = arrowPathFromPoints({ x: 10, y: 20 }, { x: 110, y: 120 });
    expect(path).toContain(`M ${points.left.x} ${points.left.y}`);
    expect(path).toContain(`L ${points.right.x} ${points.right.y}`);
  });

  it("transforms stored points with Fabric move/scale bounds", () => {
    expect(transformAnnotationPoints([{ x: 10, y: 10 }, { x: 30, y: 30 }], { left: 10, top: 10, width: 20, height: 20 }, { left: 20, top: 30, width: 40, height: 10 })).toEqual([
      { x: 20, y: 30 },
      { x: 60, y: 40 },
    ]);
  });
});
