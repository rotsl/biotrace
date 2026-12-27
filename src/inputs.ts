import * as core from "@actions/core";
import { isAIProviderKind, type AIProviderKind } from "./ai/factory";
export interface ActionInputs {
  config: string;
  githubToken: string;
  failOn: "info" | "warning" | "error";
  createLabels: boolean;
  commentMode: "update-existing" | "create-new" | "disabled";
  reportPath: string;
  aiEnabled: "auto" | "true" | "false";
  aiProvider: AIProviderKind[];
  aiModel: string;
  aiBaseUrl: string;
  aiKeyEnv: string;
  batchManifest: string;
  batchParallel: number;
  batchShardIndex: number;
  batchShardCount: number;
  batchMerge: boolean;
  batchSummaryPath: string;
  batchImageOverlap: boolean;
  batchImageOverlapPython: string;
}
export function parseInputs(): ActionInputs {
  const rf = core.getInput("fail-on") || "error";
  if (!["info", "warning", "error"].includes(rf))
    throw new Error(`Invalid fail-on: "${rf}"`);
  const rc = core.getInput("comment-mode") || "update-existing";
  if (!["update-existing", "create-new", "disabled"].includes(rc))
    throw new Error(`Invalid comment-mode: "${rc}"`);
  const ra = core.getInput("ai-enabled") || "auto";
  if (!["auto", "true", "false"].includes(ra))
    throw new Error(`Invalid ai-enabled: "${ra}"`);
  const overlap = core.getInput("batch-image-overlap") || "false";
  if (!["true", "false"].includes(overlap))
    throw new Error(`Invalid batch-image-overlap: "${overlap}"`);
  const rp = core.getInput("ai-provider") || "openai-compatible";
  const aiProvider = rp
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const p of aiProvider)
    if (!isAIProviderKind(p)) throw new Error(`Invalid ai-provider: "${p}"`);
  return {
    config: core.getInput("config") || ".github/biotrace.yml",
    githubToken: core.getInput("github-token") || "",
    failOn: rf as ActionInputs["failOn"],
    createLabels: (core.getInput("create-labels") || "true") === "true",
    commentMode: rc as ActionInputs["commentMode"],
    reportPath: core.getInput("report-path") || "biotrace-report.json",
    aiEnabled: ra as ActionInputs["aiEnabled"],
    aiProvider: aiProvider as AIProviderKind[],
    aiModel: core.getInput("ai-model") || "",
    aiBaseUrl: core.getInput("ai-base-url") || "",
    aiKeyEnv: core.getInput("ai-key-env") || "BIOTRACE_AI_API_KEY",
    batchManifest: core.getInput("batch-manifest") || "",
    batchParallel: Math.min(
      4,
      Math.max(1, Number(core.getInput("batch-parallel") || "1") || 1),
    ),
    batchShardIndex: Math.max(0, Number(core.getInput("batch-shard-index") || "0") || 0),
    batchShardCount: Math.max(1, Number(core.getInput("batch-shard-count") || "1") || 1),
    batchMerge: core.getInput("batch-merge") === "true",
    batchSummaryPath:
      core.getInput("batch-summary-path") || "biotrace-batch-summary.json",
    batchImageOverlap: overlap === "true",
    batchImageOverlapPython: core.getInput("batch-image-overlap-python") || "python3",
  };
}
