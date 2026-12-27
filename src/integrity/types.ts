export type DeclaredOrigin =
  "measured" | "simulated" | "synthetic" | "derived" | "mixed" | "unknown";
export type AuthenticityVerdict =
  | "insufficient_evidence"
  | "no_concern_detected"
  | "consistent_with_declared_origin"
  | "synthetic_pattern_detected"
  | "inconsistent_with_declared_origin"
  | "manual_review_recommended";
export type IntegrityMode = "advisory" | "warning" | "error";
export type Transformation =
  | "rounded"
  | "averaged"
  | "normalised"
  | "log_transformed"
  | "imputed"
  | "censored"
  | "winsorised"
  | "percentage"
  | "compositional"
  | "calibrated";
export type ColumnType =
  | "continuous"
  | "integer"
  | "count"
  | "percentage"
  | "proportion"
  | "likert"
  | "binary"
  | "categorical"
  | "date"
  | "identifier";
export interface ColumnRule {
  type?: ColumnType;
  minimum?: number;
  maximum?: number;
  resolution?: number;
  integer_step?: number;
  scale_minimum?: number;
  scale_maximum?: number;
  unit?: string;
}
export interface IntegrityDatasetConfig {
  id?: string;
  path?: string;
  glob?: string;
  format?: string;
  sheet?: string;
  id_column?: string;
  group_by?: string[];
  columns?: { include?: string[]; exclude?: string[] };
  column_rules?: Record<string, ColumnRule>;
  transformations?: Transformation[];
  expected_rows?: number;
  declared_origin?: DeclaredOrigin;
  profile?: string;
}
export interface AxisConfig {
  scale?: "linear" | "log10" | "log2" | "ln";
  minimum?: number;
  maximum?: number;
  label?: string;
  pixel_minimum?: number;
  pixel_maximum?: number;
}
export interface IntegrityFigureConfig {
  id?: string;
  path?: string;
  glob?: string;
  type?: string;
  declared_origin?: DeclaredOrigin;
  compare_to?: {
    dataset: string;
    x_column?: string;
    y_column?: string;
    group_column?: string;
  };
  x_axis?: AxisConfig;
  y_axis?: AxisConfig;
  panels?: Array<{ label?: string; x_axis?: AxisConfig; y_axis?: AxisConfig }>;
}
export interface IntegrityConfig {
  enabled?: boolean;
  mode?: IntegrityMode;
  declared_origin?: DeclaredOrigin;
  datasets?: IntegrityDatasetConfig[];
  figures?: IntegrityFigureConfig[];
  manuscripts?: Array<{ path?: string; glob?: string }>;
  code?: Array<{ path?: string; glob?: string }>;
  seed_replay?: {
    enabled?: boolean;
    declared_seeds?: number[];
    common_seeds?: boolean;
    search_from?: number;
    search_to?: number;
    maximum_hypotheses?: number;
    time_budget_ms?: number;
    generators?: string[];
  };
  limits?: {
    maximum_file_bytes?: number;
    maximum_rows?: number;
    maximum_columns?: number;
    maximum_figure_pixels?: number;
    maximum_total_ms?: number;
    maximum_dataset_ms?: number;
    maximum_figure_ms?: number;
  };
  report?: { include_extracted_points?: boolean; include_example_values?: boolean };
  forensics?: {
    enabled?: boolean;
    mode?: "advisory" | "warning" | "error";
    detectors?: string[];
    maximum_ms_per_figure?: number;
    maximum_forensics_ms_per_run?: number;
    reference_hashes?: string[];
    ai?: { model_path?: string | null; minimum_confidence?: number };
  };
}
export type EvidenceFamily =
  | "seed_replay"
  | "arithmetic_feasibility"
  | "duplication"
  | "distribution"
  | "digits_rounding"
  | "biological_plausibility"
  | "figure_consistency"
  | "metadata"
  | "code_declaration"
  | "image_forensics"
  | "ai_generation";
export interface EvidenceRecord {
  code: string;
  module: string;
  family: EvidenceFamily;
  dataset_id?: string;
  figure_id?: string;
  column?: string;
  series?: string;
  test: string;
  sample_size: number;
  statistic?: number | null;
  p_value?: number | null;
  q_value?: number | null;
  effect_size?: number | null;
  direction: "supports_generated" | "supports_declared" | "inconsistent" | "neutral";
  contribution: number;
  explanation: string;
  confounders_checked: string[];
  explained_by?: string;
  example_values?: number[];
  details?: Record<string, unknown>;
}
export interface TableColumn {
  name: string;
  values: Array<number | string | boolean | null>;
  raw: Array<string | null>;
  numeric: Array<number | null>;
  decimal_places: Array<number | null>;
  inferred_type: ColumnType;
}
export interface InternalTable {
  id: string;
  path: string;
  format: string;
  sheet?: string;
  columns: TableColumn[];
  file_columns: number;
  group_columns: TableColumn[];
  row_count: number;
  warnings: string[];
  metadata: Record<string, string>;
  formula_calls: string[];
  declared_origin: DeclaredOrigin;
  config: IntegrityDatasetConfig;
  sampled: boolean;
  values_used: number;
}
export interface ExtractedPoint {
  x: number;
  y: number;
  x_uncertainty: number;
  y_uncertainty: number;
  series: string;
  panel: string;
  pixel_x: number;
  pixel_y: number;
  method: string;
  confidence: number;
  kind: string;
}
export interface FigureResult {
  id: string;
  path: string;
  format: string;
  type: string;
  panels: number;
  series: string[];
  points: ExtractedPoint[];
  calibration_source: string;
  absolute_values: boolean;
  warnings: string[];
  metadata: Record<string, string>;
  hash: string;
  perceptual_hash: string;
  declared_origin: DeclaredOrigin;
  config: IntegrityFigureConfig;
  error_bars: Array<{ length: number; series: string; panel: string }>;
  bars: Array<{ value: number; series: string; panel: string }>;
}
export interface SeedReplayBest {
  generator: string;
  seed: number;
  distribution: string;
  transform: string;
  dataset_id: string;
  column: string;
  matched_values: number;
  match_bits: number;
  net_bits: number;
  offset: number;
  stride: number;
  order: string;
  subsequence?: string;
  row_positions?: number[];
  fitted_mu?: number;
  fitted_sigma?: number;
  rounding_unit?: number;
  max_residual?: number;
  rmse?: number;
  exact_match?: boolean;
}
export interface AuthenticityReport {
  schema_version: "1.0";
  enabled: boolean;
  mode: IntegrityMode;
  declared_origin: DeclaredOrigin;
  verdict: AuthenticityVerdict;
  evidence_score: number;
  score_label: "evidence_index";
  calibrated_probability: number | null;
  stability: "stable" | "unstable" | "not_applicable";
  label: string;
  datasets: Array<{
    id: string;
    path: string;
    format: string;
    sheet?: string;
    rows: number;
    columns: number;
    file_columns?: number;
    selected_columns?: number;
    values_used: number;
    declared_origin: DeclaredOrigin;
    parse_warnings: string[];
    sampled: boolean;
  }>;
  figures: Array<{
    id: string;
    path: string;
    format: string;
    type: string;
    panels: number;
    series: string[];
    points_extracted: number;
    median_extraction_uncertainty: number | null;
    calibration_source: string;
    absolute_values: boolean;
    declared_origin: DeclaredOrigin;
    parse_warnings: string[];
    sha256?: string;
    perceptual_hash?: string;
  }>;
  seed_replay: {
    enabled: boolean;
    generators_tried: string[];
    seeds_tried: number;
    hypotheses_counted: number;
    best_match: SeedReplayBest | null;
    truncated: boolean;
    coverage_complete?: boolean;
    coverage_fraction?: number;
    series_searched?: number;
    series_available?: number;
    stop_reason?:
      "complete" | "decisive_match" | "budget_exhausted" | "series_limit" | "not_run";
    unsupported_combinations?: string[];
    searched_space: string;
  };
  evidence: EvidenceRecord[];
  evidence_total: number;
  evidence_truncated: boolean;
  findings: Array<{ code: string; title: string; severity: string }>;
  confounders_checked: string[];
  confounders_not_checked: string[];
  recommended_next_evidence: string[];
  limits_hit: string[];
  checks_skipped: Array<{ check: string; reason: string }>;
  extracted_points_path?: string;
  code_evidence: Array<{
    path: string;
    line: number;
    language: string;
    kind: string;
    seed?: number;
    call: string;
  }>;
  manuscript_statistics: Array<Record<string, unknown>>;
  image_forensics?: {
    enabled: boolean;
    detectors_run: string[];
    figures_flagged: number;
    figures: Array<Record<string, unknown>>;
  };
  note: string;
}
