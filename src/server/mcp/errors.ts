import { AnnotationValidationError, EmptyChangeMaskError } from "../../review/index.js";
import { CompositionValidationError } from "../../composition/index.js";
import { ArtifactCorruptError, ArtifactValidationError } from "../../artifacts/index.js";
import { StudioKernelError } from "../../studio-kernel/implementation/studio-kernel.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export interface MappedStudioError {
  code: string;
  userMessage: string;
  retryable: boolean;
  statePreserved: boolean;
  recoveryAction?: string;
  details?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Convert domain and adapter failures into the stable MCP error contract. */
export function mapStudioError(cause: unknown): MappedStudioError {
  if (cause instanceof StudioKernelError) {
    return {
      code: cause.code,
      userMessage: cause.userMessage,
      retryable: cause.retryable,
      statePreserved: cause.statePreserved,
      ...(cause.recoveryAction ? { recoveryAction: cause.recoveryAction } : {}),
      ...(cause.details ? { details: cause.details } : {}),
    };
  }
  if (cause instanceof CompositionValidationError) {
    return {
      code: "EFFECT_OUTPUT_INVALID",
      userMessage: cause.message,
      retryable: false,
      statePreserved: true,
      details: { errors: cause.result.errors, warnings: cause.result.warnings },
    };
  }
  if (cause instanceof AnnotationValidationError) {
    return {
      code: "INPUT_INVALID",
      userMessage: cause.message,
      retryable: false,
      statePreserved: true,
      details: { errors: cause.result.errors, warnings: cause.result.warnings },
    };
  }
  if (cause instanceof EmptyChangeMaskError) {
    return {
      code: "MASK_INVALID",
      userMessage: cause.message,
      retryable: false,
      statePreserved: true,
    };
  }
  if (cause instanceof ArtifactValidationError) {
    return {
      code: "ARTIFACT_CORRUPT",
      userMessage: cause.message,
      retryable: false,
      statePreserved: true,
      details: { errors: cause.errors },
    };
  }
  if (cause instanceof ArtifactCorruptError) {
    return {
      code: "ARTIFACT_CORRUPT",
      userMessage: cause.message,
      retryable: false,
      statePreserved: true,
    };
  }
  if (isRecord(cause)
    && typeof cause.code === "string"
    && typeof cause.userMessage === "string") {
    return {
      code: cause.code,
      userMessage: cause.userMessage,
      retryable: cause.retryable === true,
      statePreserved: cause.statePreserved !== false,
      ...(typeof cause.recoveryAction === "string" ? { recoveryAction: cause.recoveryAction } : {}),
      ...(isRecord(cause.details) ? { details: cause.details } : {}),
    };
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return {
    code: "INPUT_INVALID",
    userMessage: message || "The request could not be completed.",
    retryable: false,
    statePreserved: true,
  };
}

export function errorResult(cause: unknown): CallToolResult {
  const error = mapStudioError(cause);
  return {
    isError: true,
    content: [{ type: "text", text: `${error.code}: ${error.userMessage}` }],
    structuredContent: { error },
  };
}

export function resultFor<T extends Record<string, unknown>>(
  summary: string,
  structuredContent: T,
  meta?: Record<string, unknown>,
): CallToolResult {
  return {
    content: [{ type: "text", text: summary }],
    structuredContent,
    ...(meta ? { _meta: meta } : {}),
  };
}
