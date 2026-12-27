import { z } from "zod";
const MinGrpSz = z.object({
  group_by: z.string(),
  value: z.number().int().positive(),
  severity: z.enum(["info", "warning", "error"]).optional(),
});
const MetaF = z.object({
  path: z.string().min(1),
  delimiter: z.enum(["auto", ",", "\t", ";"]).optional(),
  id_column: z.string().optional(),
  required_columns: z.array(z.string()).optional(),
  non_null: z.array(z.string()).optional(),
  unique: z.array(z.string()).optional(),
  allowed_values: z.record(z.string(), z.array(z.string())).optional(),
  minimum_group_size: MinGrpSz.optional(),
});
const FastaF = z.object({
  glob: z.string().min(1),
  alphabet: z.enum(["dna", "rna", "protein", "unrestricted"]).optional(),
  unique_ids: z.boolean().optional(),
  reject_empty_sequences: z.boolean().optional(),
  minimum_length: z.number().int().positive().optional(),
  maximum_length: z.number().int().positive().optional(),
  loss_threshold: z.number().min(0).max(1).optional(),
});
const FastqF = z.object({
  glob: z.string().min(1),
  alphabet: z.enum(["dna", "rna", "unrestricted"]).optional(),
  unique_ids: z.boolean().optional(),
  reject_empty_sequences: z.boolean().optional(),
  maximum_records: z.number().int().positive().optional(),
});
const Lin = z.object({
  id: z.string().min(1),
  inputs: z.array(z.string()),
  code: z.array(z.string()),
  outputs: z.array(z.string()),
  environment: z.array(z.string()).optional(),
  claims: z.array(z.string()).optional(),
  stale_output_severity: z.enum(["info", "warning", "error"]).optional(),
  untraceable_output_severity: z.enum(["info", "warning", "error"]).optional(),
});
const Assert = z.object({
  field: z.string().min(1),
  operator: z.enum(["==", "!=", ">", ">=", "<", "<=", "in", "not_in", "matches"]),
  value: z.unknown(),
});
const Claim = z.object({
  id: z.string().min(1),
  source: z.object({ path: z.string().min(1), marker: z.string().optional() }),
  evidence: z.object({
    path: z.string().min(1),
    match: z.record(z.string(), z.string()).optional(),
  }),
  assertions: z.array(Assert).min(1),
});
const Fig = z.object({
  path: z.string().min(1),
  generated_by: z.array(z.string()).optional(),
  depends_on: z.array(z.string()).optional(),
  caption: z
    .object({ path: z.string().min(1), marker: z.string().optional() })
    .optional(),
  require_provenance_sidecar: z.boolean().optional(),
});
const RepW = z.object({
  environment_definition: z.number().nonnegative().optional(),
  dependency_lock: z.number().nonnegative().optional(),
  dependency_constraints: z.number().nonnegative().optional(),
  random_seed: z.number().nonnegative().optional(),
  documented_entrypoint: z.number().nonnegative().optional(),
  output_manifest: z.number().nonnegative().optional(),
  figure_provenance: z.number().nonnegative().optional(),
  data_checksums: z.number().nonnegative().optional(),
  session_information: z.number().nonnegative().optional(),
});
const Rep = z.object({
  require_environment: z.boolean().optional(),
  require_lockfile: z.boolean().optional(),
  entrypoints: z.array(z.string()).optional(),
  seed_patterns: z.array(z.string()).optional(),
  require_session_info: z.boolean().optional(),
  weights: RepW.optional(),
});
const Lab = z.object({
  create: z.boolean().optional(),
  prefix: z.string().optional(),
  colours: z
    .object({
      passed: z.string().optional(),
      warning: z.string().optional(),
      blocked: z.string().optional(),
      informational: z.string().optional(),
      ai: z.string().optional(),
    })
    .optional(),
});
const Com = z.object({
  mode: z.enum(["update-existing", "create-new", "disabled"]).optional(),
  include_passed_checks: z.boolean().optional(),
  maximum_findings: z.number().int().positive().optional(),
});
const AiProviderKind = z.enum(["openai-compatible", "anthropic", "gemini"]);
const Ai = z.object({
  enabled: z.enum(["auto", "true", "false"]).optional(),
  provider: z.union([AiProviderKind, z.array(AiProviderKind)]).optional(),
  model: z.string().optional(),
  base_url: z.string().optional(),
  tasks: z
    .array(
      z.enum(["pr_summary", "method_drift", "claim_candidates", "reviewer_checklist"]),
    )
    .optional(),
  fail_open: z.boolean().optional(),
  minimum_confidence: z.number().min(0).max(1).optional(),
  maximum_changed_files: z.number().int().positive().optional(),
  maximum_patch_bytes: z.number().int().positive().optional(),
  never_send: z.array(z.string()).optional(),
});

const Origin = z.enum([
  "measured",
  "simulated",
  "synthetic",
  "derived",
  "mixed",
  "unknown",
]);
const Transformation = z.enum([
  "rounded",
  "averaged",
  "normalised",
  "log_transformed",
  "imputed",
  "censored",
  "winsorised",
  "percentage",
  "compositional",
  "calibrated",
]);
const ColumnRule = z.object({
  type: z
    .enum([
      "continuous",
      "integer",
      "count",
      "percentage",
      "proportion",
      "likert",
      "binary",
      "categorical",
      "date",
      "identifier",
    ])
    .optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  resolution: z.number().positive().optional(),
  integer_step: z.number().positive().optional(),
  scale_minimum: z.number().optional(),
  scale_maximum: z.number().optional(),
  unit: z.string().optional(),
});
const Axis = z.object({
  scale: z.enum(["linear", "log10", "log2", "ln"]).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  label: z.string().optional(),
  pixel_minimum: z.number().optional(),
  pixel_maximum: z.number().optional(),
});
const IntegrityDataset = z.object({
  id: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  glob: z.string().min(1).optional(),
  format: z.string().optional(),
  sheet: z.string().optional(),
  id_column: z.string().optional(),
  group_by: z.array(z.string()).optional(),
  columns: z
    .object({
      include: z.array(z.string()).optional(),
      exclude: z.array(z.string()).optional(),
    })
    .optional(),
  column_rules: z.record(z.string(), ColumnRule).optional(),
  transformations: z.array(Transformation).optional(),
  expected_rows: z.number().int().nonnegative().optional(),
  declared_origin: Origin.optional(),
  profile: z.string().optional(),
});
const IntegrityFigure = z.object({
  id: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  glob: z.string().min(1).optional(),
  type: z.string().optional(),
  declared_origin: Origin.optional(),
  compare_to: z
    .object({
      dataset: z.string().min(1),
      x_column: z.string().optional(),
      y_column: z.string().optional(),
      group_column: z.string().optional(),
    })
    .optional(),
  x_axis: Axis.optional(),
  y_axis: Axis.optional(),
  panels: z
    .array(
      z.object({
        label: z.string().optional(),
        x_axis: Axis.optional(),
        y_axis: Axis.optional(),
      }),
    )
    .optional(),
});
const PathOrGlob = z.object({
  path: z.string().min(1).optional(),
  glob: z.string().min(1).optional(),
});
const Integrity = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(["advisory", "warning", "error"]).optional(),
  declared_origin: Origin.optional(),
  datasets: z.array(IntegrityDataset).optional(),
  figures: z.array(IntegrityFigure).optional(),
  manuscripts: z.array(PathOrGlob).optional(),
  code: z.array(PathOrGlob).optional(),
  seed_replay: z
    .object({
      enabled: z.boolean().optional(),
      declared_seeds: z.array(z.number().int()).optional(),
      common_seeds: z.boolean().optional(),
      search_from: z.number().int().optional(),
      search_to: z.number().int().optional(),
      maximum_hypotheses: z.number().int().positive().optional(),
      time_budget_ms: z.number().int().positive().optional(),
      generators: z.array(z.string()).optional(),
    })
    .optional(),
  limits: z
    .object({
      maximum_file_bytes: z.number().int().positive().optional(),
      maximum_rows: z.number().int().positive().optional(),
      maximum_columns: z.number().int().positive().optional(),
      maximum_figure_pixels: z.number().int().positive().optional(),
      maximum_total_ms: z.number().int().positive().optional(),
      maximum_dataset_ms: z.number().int().positive().optional(),
      maximum_figure_ms: z.number().int().positive().optional(),
    })
    .optional(),
  report: z
    .object({
      include_extracted_points: z.boolean().optional(),
      include_example_values: z.boolean().optional(),
    })
    .optional(),
  forensics: z
    .object({
      enabled: z.boolean().optional(),
      mode: z.enum(["advisory", "warning", "error"]).optional(),
      detectors: z.array(z.string()).optional(),
      maximum_ms_per_figure: z.number().int().positive().optional(),
      maximum_forensics_ms_per_run: z.number().int().positive().optional(),
      reference_hashes: z.array(z.string()).optional(),
      ai: z
        .object({
          model_path: z.string().nullable().optional(),
          minimum_confidence: z.number().min(0).max(1).optional(),
        })
        .optional(),
    })
    .optional(),
});
export const BioTraceConfigSchema = z
  .object({
    version: z.literal(1),
    repository: z
      .object({
        languages: z.array(z.enum(["R", "Python"])).optional(),
        organisms: z
          .array(
            z.object({
              scientific_name: z.string(),
              taxonomy_id: z.number().int().positive().optional(),
            }),
          )
          .optional(),
        analysis_types: z.array(z.string()).optional(),
      })
      .optional(),
    files: z
      .object({
        metadata: z.array(MetaF).optional(),
        fasta: z.array(FastaF).optional(),
        fastq: z.array(FastqF).optional(),
      })
      .optional(),
    lineage: z.array(Lin).optional(),
    reproducibility: Rep.optional(),
    claims: z.array(Claim).optional(),
    figures: z.array(Fig).optional(),
    labels: Lab.optional(),
    comment: Com.optional(),
    ai: Ai.optional(),
    integrity: Integrity.optional(),
  })
  .strict();
