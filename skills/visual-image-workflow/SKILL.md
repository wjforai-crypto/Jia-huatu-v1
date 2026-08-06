---
name: visual-image-workflow
description: Turn a natural-language image prompt into a reviewable SVG composition preview, require explicit composition approval, generate the real image with the host image tool, then open an annotation canvas for region-specific edits and version comparison. Use for covers, illustrations, posters, keyframes, product concepts, inpainting, outpainting, or any image task where the user wants to inspect composition before generation or circle areas for precise revision.
---

# Jia Huatu v1 Workflow

This file intentionally keeps the compatibility Skill slug `visual-image-workflow`. Use the Jia Huatu v1 MCP tools as the project and version authority. Internal tool names (`visual_*`) and schemas (`visual-image-studio.*`) are stable integration identifiers. Keep conversation natural; do not expose internal project IDs unless diagnosing a failure.

## Start or resume

1. For a new prompt, call `visual_project_open` with `mode: create`, the original prompt, use case, aspect ratio, references, expression goals, and hard constraints.
2. For an existing project, call `visual_project_open` with `mode: resume` and the known project ID.
3. Read the `next` field from every result (for example `PlanComposition`, `GenerateImage`, or `EditImage`). Never infer the phase from chat history when the project can be read.

If the tools are missing or disabled, report that the plugin is unavailable. Do not pretend an HTML mockup or a manually written prompt is a completed plugin result.

## Plan the composition

When `next` is `PlanComposition`:

1. Convert the user's intent into a versioned `CompositionDocument` containing canvas ratio, subjects with normalized positions, foreground/midground/background, camera, perspective, visual center, visual flow, lighting, palette, text/negative-space zones, semantic meaning, preserve constraints, and negative constraints.
2. Call `visual_project_advance` with `CompleteEffect` and the exact pending effect ID.
3. Call `visual_studio_open` to show the deterministic SVG preview.
4. Explain only the most important composition choices and wait.

The model supplies structured composition data, never executable HTML. The server owns validation and SVG rendering.

## Require the approval gate

Do not approve a composition from silence, vague satisfaction, or a prior general instruction to create images. Require an explicit confirmation such as “确认构图”, “按这个生成”, or an equivalent unambiguous statement.

- For a composition change, call `visual_project_advance` with `ReviseComposition`, then complete the new planning effect and reopen the Studio.
- For confirmation, call `visual_project_advance` with `ApproveComposition` targeting the exact composition revision.

Never call the image tool before the project returns `GenerateImage`.

## Generate the real image

When `next` is `GenerateImage`:

1. Use the packet's compiled prompt, ratio, constraints, and references with the built-in image generation tool.
2. Treat the SVG as a storyboard of intent, not a raster source to trace. In the default `interpretive` mode, preserve meaning, visual hierarchy, subject relationships, reading direction, text-safe areas, and hard constraints while allowing the image model to improve silhouette, spacing, scale, perspective, staging, atmosphere, and visual rhythm. Use `strict` only when the user explicitly needs literal placement.
3. Do not add exact SVG coordinates back into an interpretive or balanced prompt. Do not include SVG labels, frames, arrows, callouts, or grid lines in the final image.
4. On success, call `visual_artifact_record` with the effect ID and the stable local image path or host artifact reference.
5. Reopen or inspect the actual generated media before saying generation succeeded.
6. If the host provides no stable artifact reference, preserve the pending effect and ask the user to import the generated image. Do not send image base64 through ordinary model-visible tool arguments.

An SVG, Prompt, placeholder, or plan is not a generated image.

## Review and edit

1. Call `visual_studio_open` for the current image revision.
2. Let the user mark modify, preserve, comment, crop, and outpaint regions in the canvas.
3. Treat the saved `AnnotationDocument` as the editable truth. Keep source image, annotation overlay, change mask, and preserve mask separate.
4. When the project returns `EditImage`, edit the exact source revision—not an assumed latest file.
5. If the built-in tool lacks an explicit mask input, send the original plus the annotation overlay and structured instructions; record the mode as `guided-overlay`.
6. Use `exact-mask` only when the executing adapter actually accepts the exported mask.
7. Record the resulting image through `visual_artifact_record`, inspect it, and show before/after comparison.

Never render annotation marks into the finished image. Preserve unmarked content unless the user explicitly requests a global change.

## Versions and recovery

- Every generation and edit creates an immutable revision.
- Accepting or restoring moves a branch pointer; it does not delete history.
- Send `expectedProjectVersion` and a unique `commandId` for every state change.
- On `VERSION_CONFLICT`, read the project again and reapply the user's intent only after checking the current target revision.
- On stale or failed external effects, keep the previous state and use the returned recovery action.
- Never silently switch source images, branches, aspect ratios, or execution modes.

## Completion boundary

Call an image accepted only after the user confirms the real inspected result. Do not upload, publish, or delete images automatically.
