import type {
  EvidenceFamily,
  EvidenceRecord,
  FigureResult,
  InternalTable,
} from "./types";
import {
  andersonNormal,
  chiSquareCounts,
  chiSquareP,
  correlation,
  fP,
  ksNormal,
  mean,
  median,
  normalCdf,
  quantile,
  runsTest,
  sd,
  tP,
  variance,
} from "./stats";
import { redactSecrets } from "../utils/patterns";

export function evidence(
  partial: Partial<EvidenceRecord> &
    Pick<EvidenceRecord, "code" | "module" | "family" | "test" | "explanation">,
): EvidenceRecord {
  return {
    sample_size: 0,
    statistic: null,
    p_value: null,
    q_value: null,
    effect_size: null,
    direction: "supports_generated",
    contribution: 0,
    confounders_checked: [],
    ...partial,
    explanation: redactSecrets(partial.explanation),
  };
}
export interface CodeEvidence {
  path: string;
  line: number;
  language: string;
  kind: string;
  seed?: number;
  call: string;
}
const LANGUAGE_BY_EXT: Record<string, string> = {
  py: "python",
  r: "r",
  rmd: "r_markdown",
  qmd: "quarto",
  ipynb: "jupyter",
  jl: "julia",
  m: "matlab",
  do: "stata",
  sps: "spss",
  js: "javascript",
  ts: "typescript",
  sh: "shell",
  bash: "shell",
  yml: "yaml",
  yaml: "yaml",
  md: "markdown",
  tex: "latex",
};
export function scanCodeText(filePath: string, text: string): CodeEvidence[] {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  const language = LANGUAGE_BY_EXT[ext] ?? "text";
  const out: CodeEvidence[] = [];
  const seedPatterns = [
    /\bset\.seed\s*\(\s*(-?\d+)\s*\)/,
    /\bnp\.random\.seed\s*\(\s*(-?\d+)\s*\)/,
    /\bnumpy\.random\.seed\s*\(\s*(-?\d+)\s*\)/,
    /\brandom\.seed\s*\(\s*(-?\d+)\s*\)/,
    /\bdefault_rng\s*\(\s*(-?\d+)\s*\)/,
    /\bRandomState\s*\(\s*(-?\d+)\s*\)/,
    /\bPCG64(?:DXSM)?\s*\(\s*(-?\d+)\s*\)/,
    /\brandom_state\s*=\s*(-?\d+)\b/,
    /\bseed\s*=\s*(-?\d+)\b/,
    /\bRandom\.seed!\s*\(\s*(-?\d+)\s*\)/,
    /\brng\s*\(\s*(-?\d+)\s*\)/,
    /\bset\s+seed\s+(-?\d+)\b/i,
  ];
  const generatorPattern =
    /\b(rnorm|runif|rbinom|rpois|sample|shuffle|np\.random\.\w+|numpy\.random\.\w+|random\.\w+|default_rng|RandomState|randn?|randi|randperm|MersenneTwister|Xoshiro|mulberry32|splitmix32|xoshiro\w*|sfc32|jsf32|Faker|faker)\b/;
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const pattern of seedPatterns) {
      const m = line.match(pattern);
      if (m) {
        out.push({
          path: filePath,
          line: index + 1,
          language,
          kind: "seed_declaration",
          seed: Number(m[1]),
          call: redactSecrets(line.trim().slice(0, 160)),
        });
        break;
      }
    }
    if (generatorPattern.test(line) && !seedPatterns.some((p) => p.test(line))) {
      out.push({
        path: filePath,
        line: index + 1,
        language,
        kind: /faker/i.test(line) ? "synthetic_library_call" : "generator_call",
        call: redactSecrets(line.trim().slice(0, 160)),
      });
    }
    if (
      /\b(data|values|dataset|results?)\s+(were|was|are|is)\s+(simulated|synthetic|generated)\b/i.test(
        line,
      ) ||
      /\bsimulated data\b/i.test(line)
    ) {
      out.push({
        path: filePath,
        line: index + 1,
        language,
        kind: "declared_simulation",
        call: redactSecrets(line.trim().slice(0, 160)),
      });
    }
  });
  return out.slice(0, 500);
}
export interface ManuscriptStatistic {
  kind: string;
  values: Record<string, number>;
  decimals: Record<string, number>;
  ambiguous: boolean;
  source_path: string;
}
function decimalsOf(text: string): number {
  return text.includes(".") ? text.split(".")[1]!.length : 0;
}
export function extractManuscriptStatistics(
  filePath: string,
  text: string,
): { statistics: ManuscriptStatistic[]; declared_origin: string | null } {
  const stats: ManuscriptStatistic[] = [];
  const push = (
    kind: string,
    values: Record<string, number>,
    decimals: Record<string, number>,
    ambiguous = false,
  ): void => {
    stats.push({ kind, values, decimals, ambiguous, source_path: filePath });
  };
  for (const m of text.matchAll(
    /(-?\d+(?:\.\d+)?)\s*(?:±|\+-|\+\/-)\s*(\d+(?:\.\d+)?)(?:\s*\(?\s*(SD|SEM|SE)\b)?/gi,
  )) {
    push(
      "mean_spread",
      { mean: Number(m[1]), spread: Number(m[2]) },
      {
        mean: decimalsOf(m[1]!),
        spread: decimalsOf(m[2]!),
      },
      !m[3],
    );
    if (m[3])
      stats[stats.length - 1]!.values.spread_is_sem = /SEM|SE/i.test(m[3]) ? 1 : 0;
  }
  for (const m of text.matchAll(
    /mean\s*(?:=|of)?\s*(-?\d+(?:\.\d+)?)[^.\n]{0,40}?\b(SD|SEM|SE)\s*(?:=|of)?\s*(\d+(?:\.\d+)?)/gi,
  ))
    push(
      "mean_spread",
      {
        mean: Number(m[1]),
        spread: Number(m[3]),
        spread_is_sem: /SEM|SE/i.test(m[2]!) ? 1 : 0,
      },
      { mean: decimalsOf(m[1]!), spread: decimalsOf(m[3]!) },
    );
  for (const m of text.matchAll(/\bn\s*=\s*(\d+)\b/gi))
    push("sample_size", { n: Number(m[1]) }, { n: 0 });
  for (const m of text.matchAll(
    /(\d+(?:\.\d+)?)\s*%\s*(?:\((\d+)\s*(?:\/|of)\s*(\d+)\))?/g,
  ))
    push(
      "percentage",
      {
        percent: Number(m[1]),
        ...(m[2] ? { numerator: Number(m[2]), denominator: Number(m[3]) } : {}),
      },
      { percent: decimalsOf(m[1]!) },
      !m[2],
    );
  for (const m of text.matchAll(/\br\s*=\s*(-?\d+(?:\.\d+)?)/gi))
    push("correlation", { r: Number(m[1]) }, { r: decimalsOf(m[1]!) });
  for (const m of text.matchAll(
    /\bt\s*\(\s*(\d+(?:\.\d+)?)\s*\)\s*=\s*(-?\d+(?:\.\d+)?)/gi,
  ))
    push("t_statistic", { df: Number(m[1]), t: Number(m[2]) }, { t: decimalsOf(m[2]!) });
  for (const m of text.matchAll(
    /\bF\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*=\s*(\d+(?:\.\d+)?)/gi,
  ))
    push(
      "f_statistic",
      { df1: Number(m[1]), df2: Number(m[2]), f: Number(m[3]) },
      { f: decimalsOf(m[3]!) },
    );
  for (const m of text.matchAll(
    /(?:χ²|chi-?square|χ2|X2)\s*(?:\(\s*(\d+)\s*\))?\s*=\s*(\d+(?:\.\d+)?)/gi,
  ))
    push(
      "chi_square",
      { df: Number(m[1] ?? 1), chi_square: Number(m[2]) },
      { chi_square: decimalsOf(m[2]!) },
      !m[1],
    );
  for (const m of text.matchAll(
    /\bp\s*([<=>])\s*(0?\.\d+|\d+(?:\.\d+)?(?:e[-+]?\d+)?)/gi,
  ))
    push("p_value", { p: Number(m[2]) }, { p: decimalsOf(m[2]!) }, m[1] !== "=");
  let declared: string | null = null;
  if (
    /\b(data|values|dataset|results?)\s+(were|was|are|is)\s+(simulated|synthetic)\b/i.test(
      text,
    ) ||
    /\bsimulated data\b/i.test(text)
  )
    declared = "simulated";
  else if (/\bmeasured data\b/i.test(text)) declared = "measured";
  return { statistics: stats.slice(0, 1000), declared_origin: declared };
}
function roundingInterval(value: number, decimals: number): [number, number] {
  const half = 0.5 * 10 ** -decimals;
  return [value - half, value + half];
}
export function arithmeticEvidence(
  stats: ManuscriptStatistic[],
  tables: InternalTable[],
): EvidenceRecord[] {
  const out: EvidenceRecord[] = [];
  const sampleSizes = stats
    .filter((s) => s.kind === "sample_size")
    .map((s) => s.values.n!);
  const defaultN = sampleSizes.length ? median(sampleSizes) : undefined;
  for (const stat of stats) {
    if (stat.kind === "mean_spread" && defaultN) {
      const { mean: reportedMean, spread } = stat.values as {
        mean: number;
        spread: number;
      };
      const n = defaultN;
      const isSem = stat.values.spread_is_sem === 1;
      const impliedSd = isSem ? spread * Math.sqrt(n) : spread;
      const [meanLo, meanHi] = roundingInterval(reportedMean, stat.decimals.mean ?? 2);
      const integerTotalLo = Math.ceil(meanLo * n - 1e-9);
      const integerTotalHi = Math.floor(meanHi * n + 1e-9);
      const integerFeasible = integerTotalHi >= integerTotalLo;
      const likertLike = tables.some((t) =>
        t.columns.some(
          (c) =>
            c.inferred_type === "likert" ||
            t.config.column_rules?.[c.name]?.type === "likert",
        ),
      );
      if (likertLike && !integerFeasible)
        out.push(
          evidence({
            code: "authenticity.arithmetic_grim",
            module: "arithmetic_feasibility",
            family: "arithmetic_feasibility",
            test: "grim_mean_integer",
            sample_size: n,
            statistic: reportedMean * n,
            direction: "inconsistent",
            contribution: 90,
            explanation: `Reported mean ${reportedMean} with n=${n} cannot come from integer values after rounding. This shows inconsistency in the reported summary, not how the values were produced.`,
            confounders_checked: ["rounding interval", "sample size from manuscript"],
            explained_by:
              "Supply the unrounded table, the exact denominator, or a corrected mean.",
          }),
        );
      if (likertLike && integerFeasible) {
        let feasibleSd = false;
        let searched = 0;
        const total = Math.round(reportedMean * n);
        const minValue = 1;
        const maxValue = 5;
        const targetVariance = impliedSd ** 2;
        outer: for (let a = 0; a <= n; a++)
          for (let b = 0; b <= n - a; b++)
            for (let c = 0; c <= n - a - b; c++)
              for (let d = 0; d <= n - a - b - c; d++) {
                const e = n - a - b - c - d;
                searched++;
                if (searched > 200000) break outer;
                if (a * minValue + b * 2 + c * 3 + d * 4 + e * maxValue !== total)
                  continue;
                const values = [
                  ...Array(a).fill(1),
                  ...Array(b).fill(2),
                  ...Array(c).fill(3),
                  ...Array(d).fill(4),
                  ...Array(e).fill(5),
                ];
                const candidateSd = sd(values);
                const [sdLo, sdHi] = roundingInterval(spread, stat.decimals.spread ?? 2);
                const candidateSpread = isSem ? candidateSd / Math.sqrt(n) : candidateSd;
                if (candidateSpread >= sdLo && candidateSpread <= sdHi) {
                  feasibleSd = true;
                  break outer;
                }
                void targetVariance;
              }
        if (!feasibleSd && searched <= 200000)
          out.push(
            evidence({
              code: "authenticity.arithmetic_grimmer",
              module: "arithmetic_feasibility",
              family: "arithmetic_feasibility",
              test: "grimmer_sd_integer_scale",
              sample_size: n,
              statistic: impliedSd,
              direction: "inconsistent",
              contribution: 85,
              explanation: `No integer-scale distribution on 1 to 5 with n=${n} gives the reported mean and spread after rounding in a bounded reconstruction search.`,
              confounders_checked: ["rounding interval", "bounded reconstruction search"],
              explained_by: "Supply the response counts or the unrounded summary.",
            }),
          );
        else if (!feasibleSd)
          out.push(
            evidence({
              code: "authenticity.arithmetic_reconstruction_exhausted",
              module: "arithmetic_feasibility",
              family: "arithmetic_feasibility",
              test: "reconstruction_search_exhausted",
              sample_size: n,
              direction: "neutral",
              contribution: 0,
              explanation:
                "The bounded reconstruction search was exhausted before feasibility could be settled.",
              confounders_checked: ["search budget"],
            }),
          );
      }
      for (const table of tables) {
        for (const column of table.columns) {
          const rule = table.config.column_rules?.[column.name];
          const lo = rule?.scale_minimum ?? rule?.minimum;
          const hi = rule?.scale_maximum ?? rule?.maximum;
          if (lo !== undefined && hi !== undefined) {
            const bhatiaDavis = Math.sqrt(
              Math.max(0, (hi - reportedMean) * (reportedMean - lo)),
            );
            const popoviciu = (hi - lo) / 2;
            const bound =
              Math.min(bhatiaDavis, popoviciu) * Math.sqrt(n / Math.max(1, n - 1));
            if (impliedSd > bound + 0.5 * 10 ** -(stat.decimals.spread ?? 2))
              out.push(
                evidence({
                  code: "authenticity.arithmetic_impossible_sd",
                  module: "arithmetic_feasibility",
                  family: "arithmetic_feasibility",
                  dataset_id: table.id,
                  column: column.name,
                  test: "bounded_scale_sd",
                  sample_size: n,
                  statistic: impliedSd,
                  effect_size: impliedSd - bound,
                  direction: "inconsistent",
                  contribution: 90,
                  explanation: `Implied SD ${impliedSd.toFixed(3)} exceeds the maximum possible SD ${bound.toFixed(3)} for the declared scale bounds.`,
                  confounders_checked: [
                    "Bhatia-Davis bound",
                    "Popoviciu bound",
                    "rounding interval",
                  ],
                  explained_by: "Supply the scale bounds and unrounded summary.",
                }),
              );
          }
        }
      }
      if (!isSem && spread > 0 && n > 1) {
        const sem = spread / Math.sqrt(n);
        const matchingSem = stats.some(
          (s) =>
            s.kind === "mean_spread" &&
            s !== stat &&
            Math.abs(s.values.spread! - sem) < 0.01,
        );
        if (matchingSem)
          out.push(
            evidence({
              code: "authenticity.arithmetic_sd_sem",
              module: "arithmetic_feasibility",
              family: "arithmetic_feasibility",
              test: "sd_sem_consistency",
              sample_size: n,
              direction: "neutral",
              contribution: 0,
              explanation:
                "A second reported spread matches SD divided by sqrt(n), which is consistent with an SEM label.",
              confounders_checked: ["SD and SEM relation"],
            }),
          );
      }
    }
    if (stat.kind === "percentage" && stat.values.denominator) {
      const { percent, numerator, denominator } = stat.values as {
        percent: number;
        numerator: number;
        denominator: number;
      };
      const exact = (100 * numerator) / denominator;
      const [lo, hi] = roundingInterval(percent, stat.decimals.percent ?? 1);
      if (exact < lo || exact > hi)
        out.push(
          evidence({
            code: "authenticity.arithmetic_percentage",
            module: "arithmetic_feasibility",
            family: "arithmetic_feasibility",
            test: "percentage_denominator",
            sample_size: denominator,
            statistic: exact,
            direction: "inconsistent",
            contribution: 80,
            explanation: `${numerator} of ${denominator} is ${exact.toFixed(3)} percent, outside the rounding interval for ${percent} percent.`,
            confounders_checked: ["rounding interval", "stated denominator"],
            explained_by: "Supply the denominator used for the percentage.",
          }),
        );
    }
    if (stat.kind === "percentage" && !stat.values.denominator && defaultN) {
      const percent = stat.values.percent!;
      const [lo, hi] = roundingInterval(percent, stat.decimals.percent ?? 1);
      const feasible = Array.from(
        { length: defaultN + 1 },
        (_, k) => (100 * k) / defaultN,
      ).some((v) => v >= lo && v <= hi);
      if (!feasible)
        out.push(
          evidence({
            code: "authenticity.arithmetic_percentage",
            module: "arithmetic_feasibility",
            family: "arithmetic_feasibility",
            test: "percentage_denominator_feasibility",
            sample_size: defaultN,
            direction: "inconsistent",
            contribution: 70,
            explanation: `No count out of n=${defaultN} rounds to ${percent} percent.`,
            confounders_checked: ["rounding interval", "manuscript sample size"],
            explained_by: "Supply the denominator used for the percentage.",
          }),
        );
    }
  }
  const pStats = stats.filter((s) => s.kind === "p_value" && !s.ambiguous);
  const recomputed: Array<{ label: string; p: number }> = [];
  for (const stat of stats) {
    if (stat.kind === "t_statistic")
      recomputed.push({ label: "t", p: tP(Math.abs(stat.values.t!), stat.values.df!) });
    if (stat.kind === "f_statistic")
      recomputed.push({
        label: "F",
        p: fP(stat.values.f!, stat.values.df1!, stat.values.df2!),
      });
    if (stat.kind === "chi_square")
      recomputed.push({
        label: "chi-square",
        p: chiSquareP(stat.values.chi_square!, stat.values.df!),
      });
    if (stat.kind === "correlation" && defaultN && defaultN > 2) {
      const r = stat.values.r!;
      if (Math.abs(r) < 1) {
        const t = r * Math.sqrt((defaultN - 2) / (1 - r * r));
        recomputed.push({ label: "correlation", p: tP(Math.abs(t), defaultN - 2) });
      }
    }
  }
  if (pStats.length && recomputed.length) {
    const reported = pStats[0]!.values.p!;
    const closest = recomputed.sort(
      (a, b) => Math.abs(a.p - reported) - Math.abs(b.p - reported),
    )[0]!;
    const tolerance = 0.5 * 10 ** -(pStats[0]!.decimals.p ?? 3) + 0.002;
    if (Math.abs(closest.p - reported) > tolerance)
      out.push(
        evidence({
          code: "authenticity.arithmetic_p_value",
          module: "arithmetic_feasibility",
          family: "arithmetic_feasibility",
          test: "recomputed_p_value",
          sample_size: defaultN ?? 0,
          statistic: closest.p,
          p_value: closest.p,
          direction: "inconsistent",
          contribution: 55,
          explanation: `The reported p value does not match the p value recomputed from the reported ${closest.label} statistic within rounding tolerance.`,
          confounders_checked: ["rounding interval"],
          explained_by:
            "Supply the test output or the exact statistic and degrees of freedom.",
        }),
      );
  }
  return out;
}
function numericValues(table: InternalTable, columnIndex: number): number[] {
  return table.columns[columnIndex]!.numeric.filter((v) => v !== null) as number[];
}
export function duplicationEvidence(tables: InternalTable[]): EvidenceRecord[] {
  const out: EvidenceRecord[] = [];
  for (const table of tables) {
    const rowKeys = new Map<string, number>();
    for (let r = 0; r < table.row_count; r++) {
      const key = table.columns.map((c) => c.raw[r] ?? "").join("\u0001");
      if (key.split("\u0001").join("")) rowKeys.set(key, (rowKeys.get(key) ?? 0) + 1);
    }
    const duplicateRows = [...rowKeys.values()]
      .filter((v) => v > 1)
      .reduce((a, v) => a + v - 1, 0);
    if (
      duplicateRows >= 2 &&
      table.row_count >= 10 &&
      table.columns.length >= 2 &&
      duplicateRows / table.row_count > 0.05
    )
      out.push(
        evidence({
          code: "authenticity.duplication_rows",
          module: "duplication",
          family: "duplication",
          dataset_id: table.id,
          test: "exact_duplicate_rows",
          sample_size: table.row_count,
          statistic: duplicateRows,
          effect_size: duplicateRows / table.row_count,
          contribution: Math.min(70, 20 + 80 * (duplicateRows / table.row_count)),
          explanation: `${duplicateRows} row(s) duplicate another row exactly across all supplied columns.`,
          confounders_checked: ["all supplied columns"],
          explained_by: "Supply row identifiers or explain repeated observations.",
        }),
      );
    for (let i = 0; i < table.columns.length; i++) {
      for (let j = i + 1; j < table.columns.length; j++) {
        const a = table.columns[i]!;
        const b = table.columns[j]!;
        const pairs: Array<[number, number]> = [];
        for (let r = 0; r < table.row_count; r++)
          if (a.numeric[r] !== null && b.numeric[r] !== null)
            pairs.push([a.numeric[r]!, b.numeric[r]!]);
        if (pairs.length < 8) continue;
        const av = pairs.map((p) => p[0]);
        const bv = pairs.map((p) => p[1]);
        const corr = correlation(av, bv);
        const transforms: Array<{ name: string; values: number[] }> = [
          { name: "identity", values: av },
          { name: "log", values: av.map((v) => (v > 0 ? Math.log(v) : NaN)) },
          { name: "reciprocal", values: av.map((v) => (v !== 0 ? 1 / v : NaN)) },
        ];
        for (const transform of transforms) {
          if (transform.values.some((v) => !Number.isFinite(v))) continue;
          const c = correlation(transform.values, bv);
          if (Math.abs(c) > 0.999999) {
            const slope = (sd(bv) / (sd(transform.values) || 1)) * Math.sign(c);
            const intercept = mean(bv) - slope * mean(transform.values);
            const maxResidual = Math.max(
              ...pairs.map((_, k) =>
                Math.abs(bv[k]! - (intercept + slope * transform.values[k]!)),
              ),
            );
            const scale = Math.max(1e-9, sd(bv));
            const placesOf = (col: typeof a): number => {
              const places = col.decimal_places.filter((v) => v !== null) as number[];
              return places.length ? Math.max(...places) : 6;
            };
            const roundingTolerance =
              0.5 * 10 ** -placesOf(b) +
              Math.abs(slope) * 0.5 * 10 ** -placesOf(a) +
              1e-9;
            if (maxResidual <= roundingTolerance)
              out.push(
                evidence({
                  code: "authenticity.duplication_transform",
                  module: "duplication",
                  family: "duplication",
                  dataset_id: table.id,
                  column: `${a.name} -> ${b.name}`,
                  test: `exact_${transform.name}_transform`,
                  sample_size: pairs.length,
                  statistic: c,
                  effect_size: maxResidual / scale,
                  contribution:
                    transform.name === "identity" &&
                    Math.abs(slope - 1) < 1e-9 &&
                    Math.abs(intercept) < 1e-9
                      ? 75
                      : 60,
                  explanation: `Column ${b.name} is an exact affine function of the ${transform.name} transform of ${a.name} for ${pairs.length} paired values.`,
                  confounders_checked: ["paired non-missing values", "residual scale"],
                  explained_by:
                    "Declare the derivation in transformations or supply the source column definition.",
                }),
              );
          }
        }
        const ranks = (v: number[]): number[] => {
          const sorted = [...v].sort((x, y) => x - y);
          return v.map((x) => sorted.indexOf(x));
        };
        if (
          pairs.length >= 12 &&
          Math.abs(correlation(ranks(av), ranks(bv))) > 0.999999 &&
          Math.abs(corr) < 0.999999
        )
          out.push(
            evidence({
              code: "authenticity.duplication_rank_transform",
              module: "duplication",
              family: "duplication",
              dataset_id: table.id,
              column: `${a.name} -> ${b.name}`,
              test: "exact_rank_transform",
              sample_size: pairs.length,
              contribution: 45,
              explanation: `Columns ${a.name} and ${b.name} have identical ranks for ${pairs.length} paired values.`,
              confounders_checked: ["paired non-missing values"],
              explained_by: "Declare a rank or monotonic derivation.",
            }),
          );
        const offset = bv[0]! - av[0]!;
        if (
          pairs.length >= 10 &&
          pairs.every(([x, y]) => Math.abs(y - x - offset) < 0.002) &&
          offset !== 0
        )
          out.push(
            evidence({
              code: "authenticity.duplication_constant_offset",
              module: "duplication",
              family: "duplication",
              dataset_id: table.id,
              column: `${a.name} -> ${b.name}`,
              test: "constant_offset_reuse",
              sample_size: pairs.length,
              statistic: offset,
              contribution: 65,
              explanation: `Column ${b.name} reuses ${a.name} with a constant offset for ${pairs.length} values.`,
              confounders_checked: ["paired non-missing values"],
              explained_by: "Explain the paired design or calibration offset.",
            }),
          );
      }
    }
    for (let c = 0; c < table.columns.length; c++) {
      const values = numericValues(table, c);
      if (values.length < 12) continue;
      // Design columns such as dose levels repeat by construction.
      if (new Set(values).size / values.length < 0.5) continue;
      const seen = new Map<string, number>();
      let repeatedBlock = 0;
      const block = 5;
      for (let i = 0; i + block <= values.length; i++) {
        const key = values
          .slice(i, i + block)
          .map((v) => v.toPrecision(12))
          .join(",");
        if (seen.has(key)) repeatedBlock = Math.max(repeatedBlock, block);
        seen.set(key, i);
      }
      if (repeatedBlock)
        out.push(
          evidence({
            code: "authenticity.duplication_subsequence",
            module: "duplication",
            family: "duplication",
            dataset_id: table.id,
            column: table.columns[c]!.name,
            test: "repeated_subsequence",
            sample_size: values.length,
            statistic: repeatedBlock,
            contribution: 55,
            explanation: `A block of ${repeatedBlock} consecutive values repeats in ${table.columns[c]!.name}.`,
            confounders_checked: ["exact value sequence"],
            explained_by: "Supply row order and identifiers for the repeated block.",
          }),
        );
    }
  }
  for (let i = 0; i < tables.length; i++)
    for (let j = i + 1; j < tables.length; j++) {
      const aKeys = new Set<string>();
      for (let r = 0; r < tables[i]!.row_count; r++)
        aKeys.add(tables[i]!.columns.map((c) => c.raw[r] ?? "").join("\u0001"));
      let shared = 0;
      for (let r = 0; r < tables[j]!.row_count; r++)
        if (aKeys.has(tables[j]!.columns.map((c) => c.raw[r] ?? "").join("\u0001")))
          shared++;
      if (shared >= 3)
        out.push(
          evidence({
            code: "authenticity.duplication_across_files",
            module: "duplication",
            family: "duplication",
            dataset_id: tables[j]!.id,
            test: "repeated_rows_across_files",
            sample_size: tables[j]!.row_count,
            statistic: shared,
            contribution: Math.min(65, 25 + shared * 2),
            explanation: `${shared} row(s) in ${tables[j]!.id} also appear in ${tables[i]!.id}.`,
            confounders_checked: ["exact row match across supplied columns"],
            explained_by: "Explain shared control rows or supply distinct identifiers.",
          }),
        );
    }
  return out;
}
function eigenvaluesSymmetric(matrix: number[][]): number[] {
  const n = matrix.length;
  const a = matrix.map((row) => [...row]);
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i]![j]! ** 2;
    if (off < 1e-12) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p]![q]!) < 1e-12) continue;
        const theta = 0.5 * Math.atan2(2 * a[p]![q]!, a[q]![q]! - a[p]![p]!);
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        for (let k = 0; k < n; k++) {
          const akp = a[k]![p]!;
          const akq = a[k]![q]!;
          a[k]![p] = c * akp - s * akq;
          a[k]![q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p]![k]!;
          const aqk = a[q]![k]!;
          a[p]![k] = c * apk - s * aqk;
          a[q]![k] = s * apk + c * aqk;
        }
      }
    }
  }
  return a.map((row, i) => row[i]!).sort((x, y) => y - x);
}
export function distributionEvidence(tables: InternalTable[]): EvidenceRecord[] {
  const out: EvidenceRecord[] = [];
  for (const table of tables) {
    const transformations = new Set(table.config.transformations ?? []);
    const normalityP: number[] = [];
    const groupColumns = table.config.group_by ?? [];
    const groups = new Map<string, number[]>();
    if (groupColumns.length) {
      const groupIndex = table.columns.findIndex((c) => c.name === groupColumns[0]);
      if (groupIndex >= 0)
        table.columns[groupIndex]!.raw.forEach((value, row) => {
          const key = value ?? "missing";
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key)!.push(row);
        });
    }
    for (let c = 0; c < table.columns.length; c++) {
      const column = table.columns[c]!;
      const values = numericValues(table, c);
      if (values.length < 30) continue;
      if (column.inferred_type === "identifier" || column.inferred_type === "categorical")
        continue;
      const rule = table.config.column_rules?.[column.name];
      if (
        !transformations.has("log_transformed") &&
        column.inferred_type === "continuous"
      ) {
        const ks = ksNormal(values);
        const ad = andersonNormal(values);
        normalityP.push(ks.p);
        if (ks.p > 0.98 && ad.p > 0.95 && values.length >= 50)
          out.push(
            evidence({
              code: "authenticity.distribution_too_normal",
              module: "distribution",
              family: "distribution",
              dataset_id: table.id,
              column: column.name,
              test: "normality_too_close",
              sample_size: values.length,
              statistic: ks.statistic,
              p_value: ks.p,
              contribution: 18,
              explanation: `${column.name} fits a normal distribution unusually closely in both Kolmogorov-Smirnov and Anderson-Darling checks. This is weak evidence on one column.`,
              confounders_checked: ["sample size gate 30", "declared log transformation"],
              explained_by:
                "Supply instrument resolution, rounding and replicate structure.",
            }),
          );
      }
      if (rule?.resolution && !transformations.has("averaged")) {
        const expectedSd = rule.resolution / Math.sqrt(12);
        if (sd(values) < expectedSd * 0.5)
          out.push(
            evidence({
              code: "authenticity.distribution_low_variance",
              module: "distribution",
              family: "distribution",
              dataset_id: table.id,
              column: column.name,
              test: "variance_below_resolution",
              sample_size: values.length,
              statistic: sd(values),
              effect_size: sd(values) / expectedSd,
              contribution: 35,
              explanation: `Spread in ${column.name} is below the spread expected from the declared resolution alone.`,
              confounders_checked: ["declared resolution", "declared averaging"],
              explained_by: "Declare averaging or supply the instrument resolution.",
            }),
          );
      }
      if (groups.size > 1 && !transformations.has("averaged")) {
        const cvs: number[] = [];
        for (const rows of groups.values()) {
          const groupValues = rows
            .map((r) => column.numeric[r])
            .filter((v) => v !== null) as number[];
          if (groupValues.length >= 3 && mean(groupValues) !== 0)
            cvs.push(Math.abs(sd(groupValues) / mean(groupValues)));
        }
        if (cvs.length >= 3 && median(cvs) < 0.005)
          out.push(
            evidence({
              code: "authenticity.distribution_replicate_cv",
              module: "distribution",
              family: "distribution",
              dataset_id: table.id,
              column: column.name,
              test: "replicate_coefficient_of_variation",
              sample_size: values.length,
              statistic: median(cvs),
              contribution: 30,
              explanation: `Median replicate coefficient of variation in ${column.name} is below 0.5 percent across groups.`,
              confounders_checked: ["group column", "declared averaging"],
              explained_by:
                "Declare averaged replicates or supply replicate-level values.",
            }),
          );
      }
      const m = mean(values);
      const s = sd(values);
      if (s > 0 && values.length >= 100) {
        const expectedOutliers = values.length * 2 * (1 - normalCdf(3));
        const observedOutliers = values.filter((v) => Math.abs((v - m) / s) > 3).length;
        if (expectedOutliers >= 3 && observedOutliers === 0)
          out.push(
            evidence({
              code: "authenticity.distribution_missing_outliers",
              module: "distribution",
              family: "distribution",
              dataset_id: table.id,
              column: column.name,
              test: "missing_expected_outliers",
              sample_size: values.length,
              statistic: expectedOutliers,
              contribution: 20,
              explanation: `No values lie beyond three standard deviations in ${column.name}, where a fitted normal distribution predicts about ${expectedOutliers.toFixed(1)}.`,
              confounders_checked: ["fitted normal tail", "sample size gate 100"],
              explained_by: "Declare winsorising, censoring or outlier removal.",
            }),
          );
      }
      const missing = column.numeric.filter((v) => v === null).length;
      if (
        !transformations.has("imputed") &&
        values.length >= 200 &&
        missing === 0 &&
        /expected_missing/i.test(table.config.profile ?? "")
      )
        out.push(
          evidence({
            code: "authenticity.distribution_missing_missingness",
            module: "distribution",
            family: "distribution",
            dataset_id: table.id,
            column: column.name,
            test: "missing_expected_missing_values",
            sample_size: values.length,
            contribution: 15,
            explanation: `No missing values appear in ${column.name}, although the profile states missingness is expected.`,
            confounders_checked: ["declared imputation", "profile assumption"],
            explained_by: "Declare imputation or complete-case filtering.",
          }),
        );
      const sorted = [...values].sort((a, b) => a - b);
      const gaps = sorted
        .slice(1)
        .map((v, i) => v - sorted[i]!)
        .filter((g) => g > 0);
      if (gaps.length >= 30) {
        const gapCv = sd(gaps) / (mean(gaps) || 1);
        if (gapCv < 0.25)
          out.push(
            evidence({
              code: "authenticity.distribution_regular_spacing",
              module: "distribution",
              family: "distribution",
              dataset_id: table.id,
              column: column.name,
              test: "spacing_too_regular",
              sample_size: values.length,
              statistic: gapCv,
              contribution: 30,
              explanation: `Sorted spacing in ${column.name} is unusually regular.`,
              confounders_checked: ["positive gaps only"],
              explained_by: "Declare a calibration series or fixed design values.",
            }),
          );
        const increments = values.slice(1).map((v, i) => v - values[i]!);
        const roundedIncrements = increments.map((v) => v.toPrecision(8));
        const mostCommon = Math.max(
          ...[...new Set(roundedIncrements)].map(
            (key) => roundedIncrements.filter((v) => v === key).length,
          ),
        );
        if (mostCommon / increments.length > 0.5)
          out.push(
            evidence({
              code: "authenticity.distribution_repeated_increments",
              module: "distribution",
              family: "distribution",
              dataset_id: table.id,
              column: column.name,
              test: "repeated_increments",
              sample_size: values.length,
              statistic: mostCommon / increments.length,
              contribution: 35,
              explanation: `More than half of successive increments in ${column.name} are identical.`,
              confounders_checked: ["row order as supplied"],
              explained_by: "Declare a time grid, dose series or arithmetic design.",
            }),
          );
      }
      const runs = runsTest(values);
      const lag1 = correlation(values.slice(0, -1), values.slice(1));
      if (values.length >= 50 && Math.abs(lag1) > 0.9)
        out.push(
          evidence({
            code: "authenticity.distribution_autocorrelation",
            module: "distribution",
            family: "distribution",
            dataset_id: table.id,
            column: column.name,
            test: "lag1_autocorrelation",
            sample_size: values.length,
            statistic: lag1,
            p_value: runs.p,
            contribution: 20,
            explanation: `Lag-1 autocorrelation in ${column.name} is ${lag1.toFixed(3)} in supplied row order.`,
            confounders_checked: ["runs test", "row order as supplied"],
            explained_by: "Declare time ordering or smoothing.",
          }),
        );
      if (values.length >= 60) {
        let bestShift = 0;
        let bestIndex = -1;
        for (let split = 15; split <= values.length - 15; split++) {
          const left = values.slice(0, split);
          const right = values.slice(split);
          const pooled =
            Math.sqrt(
              ((left.length - 1) * variance(left) +
                (right.length - 1) * variance(right)) /
                (values.length - 2),
            ) || 1;
          const shift = Math.abs(mean(right) - mean(left)) / pooled;
          if (shift > bestShift) {
            bestShift = shift;
            bestIndex = split;
          }
        }
        if (bestShift > 2.5)
          out.push(
            evidence({
              code: "authenticity.distribution_change_point",
              module: "distribution",
              family: "distribution",
              dataset_id: table.id,
              column: column.name,
              test: "change_point_mean_shift",
              sample_size: values.length,
              statistic: bestShift,
              contribution: 25,
              explanation: `A mean shift of ${bestShift.toFixed(2)} pooled SD appears near row ${bestIndex + 1} in ${column.name}. Row and group scores should be inspected before any wider verdict.`,
              confounders_checked: ["minimum segment size 15"],
              explained_by:
                "Supply batch, date or group information for the two segments.",
            }),
          );
      }
      // Digit and rounding checks.
      const raw = column.raw.filter((v) => v !== null) as string[];
      if (raw.length >= 50 && !transformations.has("rounded")) {
        const terminal = raw
          .map((v) => v.replace(/[^0-9]/g, "").slice(-1))
          .filter(Boolean)
          .map(Number);
        if (terminal.length >= 50) {
          const counts = Array.from(
            { length: 10 },
            (_, d) => terminal.filter((v) => v === d).length,
          );
          const expected = terminal.map(() => terminal.length / 10).slice(0, 10);
          const chi = chiSquareCounts(counts, expected);
          const zeroFive = (counts[0]! + counts[5]!) / terminal.length;
          if (chi.p < 0.001 || zeroFive > 0.35)
            out.push(
              evidence({
                code: "authenticity.digits_terminal",
                module: "digits_rounding",
                family: "digits_rounding",
                dataset_id: table.id,
                column: column.name,
                test: "terminal_digit_uniformity",
                sample_size: terminal.length,
                statistic: chi.statistic,
                p_value: chi.p,
                effect_size: zeroFive,
                contribution: 30,
                explanation: `Terminal digits in ${column.name} depart from uniformity, with ${(zeroFive * 100).toFixed(1)} percent ending in 0 or 5.`,
                confounders_checked: ["sample size gate 50", "declared rounding"],
                explained_by: "Supply instrument resolution and unrounded values.",
              }),
            );
        }
        const places = column.decimal_places.filter((v) => v !== null) as number[];
        if (places.length >= 50 && new Set(places).size === 1 && places[0]! >= 2)
          out.push(
            evidence({
              code: "authenticity.digits_decimal_places",
              module: "digits_rounding",
              family: "digits_rounding",
              dataset_id: table.id,
              column: column.name,
              test: "constant_decimal_places",
              sample_size: places.length,
              statistic: places[0],
              contribution: 12,
              explanation: `Every recorded value in ${column.name} has exactly ${places[0]} decimal places. Formatting alone can explain this.`,
              confounders_checked: ["recorded text form", "declared rounding"],
              explained_by: "Supply the export formatting or unrounded values.",
            }),
          );
        const roundValues = values.filter(
          (v) => Number.isInteger(v) || Math.abs(v * 2 - Math.round(v * 2)) < 1e-9,
        ).length;
        if (
          values.length >= 50 &&
          roundValues / values.length > 0.6 &&
          column.inferred_type === "continuous"
        )
          out.push(
            evidence({
              code: "authenticity.digits_heaping",
              module: "digits_rounding",
              family: "digits_rounding",
              dataset_id: table.id,
              column: column.name,
              test: "heaping_at_round_values",
              sample_size: values.length,
              statistic: roundValues / values.length,
              contribution: 28,
              explanation: `${((100 * roundValues) / values.length).toFixed(1)} percent of values in ${column.name} fall on whole or half units.`,
              confounders_checked: ["continuous column type"],
              explained_by:
                "Supply measurement resolution or declare manual recording increments.",
            }),
          );
      }
      const positive = values.filter((v) => v > 0);
      const benfordSuitable =
        positive.length >= 100 &&
        Math.max(...positive) / Math.min(...positive) >= 100 &&
        !["percentage", "proportion", "likert", "binary", "identifier"].includes(
          column.inferred_type,
        ) &&
        !transformations.has("percentage");
      if (benfordSuitable) {
        for (const digitPosition of [1, 2]) {
          const digits = positive.map((v) => {
            const text = v.toExponential(10).replace(".", "");
            return Number(text[digitPosition - 1]);
          });
          const counts = Array.from(
            { length: digitPosition === 1 ? 9 : 10 },
            (_, i) =>
              digits.filter((d) => d === (digitPosition === 1 ? i + 1 : i)).length,
          );
          const expected = counts.map((_, i) => {
            const d = digitPosition === 1 ? i + 1 : i;
            const p =
              digitPosition === 1
                ? Math.log10(1 + 1 / d)
                : Array.from({ length: 9 }, (_, k) =>
                    Math.log10(1 + 1 / (10 * (k + 1) + d)),
                  ).reduce((a, b) => a + b, 0);
            return p * positive.length;
          });
          const chi = chiSquareCounts(counts, expected);
          if (chi.p < 0.001)
            out.push(
              evidence({
                code: "authenticity.digits_benford",
                module: "digits_rounding",
                family: "digits_rounding",
                dataset_id: table.id,
                column: column.name,
                test: `benford_digit_${digitPosition}`,
                sample_size: positive.length,
                statistic: chi.statistic,
                p_value: chi.p,
                contribution: 18,
                explanation: `Benford digit ${digitPosition} counts in ${column.name} depart from the Benford distribution. Benford was applied only because values are positive, span at least two orders of magnitude, and are not a bounded scale.`,
                confounders_checked: [
                  "at least 100 values",
                  "two orders of magnitude",
                  "not percentage or bounded scale",
                ],
                explained_by:
                  "Supply the measurement range and any assigned-number scheme.",
              }),
            );
        }
      }
    }
    if (normalityP.length >= 5) {
      const tooHigh = normalityP.filter((p) => p > 0.9).length;
      if (tooHigh / normalityP.length > 0.6)
        out.push(
          evidence({
            code: "authenticity.distribution_p_value_pattern",
            module: "distribution",
            family: "distribution",
            dataset_id: table.id,
            test: "normality_p_values_across_columns",
            sample_size: normalityP.length,
            statistic: tooHigh / normalityP.length,
            contribution: 35,
            explanation: `${tooHigh} of ${normalityP.length} columns have normality p values above 0.9. The pattern across columns carries more weight than one column alone.`,
            confounders_checked: ["at least five numeric columns"],
            explained_by:
              "Supply raw instrument files and processing steps for the columns.",
          }),
        );
    }
    const numericColumns = table.columns
      .map((c, i) => ({ c, values: numericValues(table, i) }))
      .filter(({ c, values }) => values.length >= 30 && c.inferred_type === "continuous");
    if (numericColumns.length >= 3 && numericColumns.length <= 20) {
      const n = Math.min(...numericColumns.map(({ values }) => values.length));
      const matrix = numericColumns.map(({ values }) => {
        const slice = values.slice(0, n);
        const m = mean(slice);
        const s = sd(slice) || 1;
        return slice.map((v) => (v - m) / s);
      });
      const covariance = matrix.map((a) => matrix.map((b) => correlation(a, b)));
      const eigenvalues = eigenvaluesSymmetric(covariance);
      const total = eigenvalues.reduce((a, b) => a + Math.max(0, b), 0);
      const topShare = total ? Math.max(...eigenvalues) / total : 0;
      if (topShare > 0.95)
        out.push(
          evidence({
            code: "authenticity.distribution_low_rank",
            module: "distribution",
            family: "distribution",
            dataset_id: table.id,
            test: "correlation_eigenvalue_concentration",
            sample_size: n,
            statistic: topShare,
            contribution: 30,
            explanation: `One eigenvalue carries ${(topShare * 100).toFixed(1)} percent of standardised variance across ${numericColumns.length} columns.`,
            confounders_checked: ["standardised columns", "complete leading rows"],
            explained_by: "Declare derived columns or a latent-factor model.",
          }),
        );
    }
  }
  return out;
}
export function biologicalEvidence(tables: InternalTable[]): EvidenceRecord[] {
  const out: EvidenceRecord[] = [];
  for (const table of tables) {
    const transformations = new Set(table.config.transformations ?? []);
    for (let c = 0; c < table.columns.length; c++) {
      const column = table.columns[c]!;
      const values = numericValues(table, c);
      const rule = table.config.column_rules?.[column.name];
      const type = rule?.type ?? column.inferred_type;
      const name = column.name.toLowerCase();
      if (type === "count" && values.length >= 1) {
        const m = mean(values);
        const dispersion = m > 0 ? variance(values) / m : 0;
        const zeroFraction = values.filter((v) => v === 0).length / values.length;
        if (values.some((v) => !Number.isInteger(v) || v < 0))
          out.push(
            evidence({
              code: "authenticity.biological_count_values",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              column: column.name,
              test: "count_integer_nonnegative",
              sample_size: values.length,
              direction: "inconsistent",
              contribution: 45,
              explanation: `Count column ${column.name} contains negative or non-integer values. Assumption source: column rule or inferred count type.`,
              confounders_checked: ["column type"],
              explained_by: "Declare normalised counts or correct the column type.",
            }),
          );
        else if (values.length >= 30 && dispersion < 0.7 && m > 5)
          out.push(
            evidence({
              code: "authenticity.biological_count_dispersion",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              column: column.name,
              test: "count_overdispersion",
              sample_size: values.length,
              statistic: dispersion,
              effect_size: zeroFraction,
              contribution: 22,
              explanation: `Count column ${column.name} is underdispersed relative to Poisson variation. Assumption source: count column type.`,
              confounders_checked: ["Poisson dispersion", "zero fraction"],
              explained_by: "Declare averaged or normalised counts.",
            }),
          );
      }
      if (/(^ct$|_ct$|cq|cycle_threshold)/.test(name) && values.length >= 20) {
        const repeated =
          values.length - new Set(values.map((v) => v.toPrecision(12))).size;
        if (values.some((v) => v < 5 || v > 45))
          out.push(
            evidence({
              code: "authenticity.biological_qpcr_range",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              column: column.name,
              test: "qpcr_ct_range",
              sample_size: values.length,
              direction: "inconsistent",
              contribution: 35,
              explanation: `Ct values in ${column.name} fall outside the stated default range of 5 to 45. Assumption source: column name profile.`,
              confounders_checked: ["default Ct range"],
              explained_by: "Supply the assay Ct range and detection limit.",
            }),
          );
        if (repeated / values.length > 0.3 && !transformations.has("censored"))
          out.push(
            evidence({
              code: "authenticity.biological_qpcr_repeats",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              column: column.name,
              test: "qpcr_repeated_ct",
              sample_size: values.length,
              statistic: repeated / values.length,
              contribution: 25,
              explanation: `Repeated Ct values are common in ${column.name}. Assumption source: qPCR column name profile.`,
              confounders_checked: ["declared censoring"],
              explained_by: "Declare a detection limit or supply replicate Ct values.",
            }),
          );
      }
      if ((type === "percentage" || type === "proportion") && values.length >= 1) {
        const hi = type === "percentage" ? 100 : 1;
        if (values.some((v) => v < 0 || v > hi))
          out.push(
            evidence({
              code: "authenticity.biological_percentage_bounds",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              column: column.name,
              test: "percentage_bounds",
              sample_size: values.length,
              direction: "inconsistent",
              contribution: 50,
              explanation: `Values in ${column.name} fall outside the bounds for its declared type.`,
              confounders_checked: ["column type bounds"],
              explained_by: "Correct the column type or supply denominators.",
            }),
          );
      }
      if (type === "likert" && values.length >= 1) {
        const lo = rule?.scale_minimum ?? 1;
        const hi = rule?.scale_maximum ?? 5;
        const step = rule?.integer_step ?? 1;
        if (
          values.some(
            (v) => v < lo || v > hi || Math.abs(v / step - Math.round(v / step)) > 1e-9,
          )
        )
          out.push(
            evidence({
              code: "authenticity.biological_likert_scale",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              column: column.name,
              test: "likert_scale_steps",
              sample_size: values.length,
              direction: "inconsistent",
              contribution: 50,
              explanation: `Values in ${column.name} do not fit the declared Likert scale. Assumption source: column rule.`,
              confounders_checked: ["scale bounds", "integer step"],
              explained_by:
                "Supply the scale definition or declare averaged item scores.",
            }),
          );
      }
      if (/(survival|event_time|time_to_event)/.test(name) && values.length >= 30) {
        const repeated = values.length - new Set(values).size;
        if (repeated / values.length > 0.4)
          out.push(
            evidence({
              code: "authenticity.biological_survival_times",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              column: column.name,
              test: "repeated_event_times",
              sample_size: values.length,
              statistic: repeated / values.length,
              contribution: 18,
              explanation: `Repeated event times are common in ${column.name}. Assumption source: survival column name profile.`,
              confounders_checked: ["exact event times"],
              explained_by: "Supply visit schedule and censoring indicators.",
            }),
          );
      }
      if (rule?.minimum !== undefined && values.some((v) => v < rule.minimum!))
        out.push(
          evidence({
            code: "authenticity.biological_column_minimum",
            module: "biological_plausibility",
            family: "biological_plausibility",
            dataset_id: table.id,
            column: column.name,
            test: "column_rule_minimum",
            sample_size: values.length,
            direction: "inconsistent",
            contribution: 45,
            explanation: `Values in ${column.name} fall below the declared minimum ${rule.minimum}.`,
            confounders_checked: ["column rule"],
            explained_by: "Correct the column rule or the values.",
          }),
        );
      if (rule?.maximum !== undefined && values.some((v) => v > rule.maximum!))
        out.push(
          evidence({
            code: "authenticity.biological_column_maximum",
            module: "biological_plausibility",
            family: "biological_plausibility",
            dataset_id: table.id,
            column: column.name,
            test: "column_rule_maximum",
            sample_size: values.length,
            direction: "inconsistent",
            contribution: 45,
            explanation: `Values in ${column.name} exceed the declared maximum ${rule.maximum}.`,
            confounders_checked: ["column rule"],
            explained_by: "Correct the column rule or the values.",
          }),
        );
    }
    if (table.format === "fasta" || table.format === "fastq") {
      const seqColumn = table.columns.find((c) => c.name === "sequence");
      const gcColumn = table.columns.find((c) => c.name === "gc_content");
      if (seqColumn) {
        const seqs = seqColumn.raw.filter(Boolean) as string[];
        const duplicates = seqs.length - new Set(seqs).size;
        if (duplicates >= 1)
          out.push(
            evidence({
              code: "authenticity.biological_duplicate_sequences",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              test: "duplicate_sequences",
              sample_size: seqs.length,
              statistic: duplicates,
              contribution: 35,
              explanation: `${duplicates} duplicate sequence record(s) appear in ${table.id}.`,
              confounders_checked: ["exact sequence match"],
              explained_by: "Explain duplicate records or supply read identifiers.",
            }),
          );
        if (seqs.some((s) => /^(ACGT|TGCA|AAAA|CCCC|GGGG|TTTT){4,}$/i.test(s)))
          out.push(
            evidence({
              code: "authenticity.biological_sequence_pattern",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              test: "repeated_sequence_motif",
              sample_size: seqs.length,
              contribution: 30,
              explanation: "At least one sequence is a simple repeated motif.",
              confounders_checked: ["exact motif pattern"],
              explained_by: "Supply the source reads or reference sequence.",
            }),
          );
      }
      if (gcColumn) {
        const gc = gcColumn.numeric.filter((v) => v !== null) as number[];
        if (gc.length >= 20 && sd(gc) < 0.001)
          out.push(
            evidence({
              code: "authenticity.biological_gc_constant",
              module: "biological_plausibility",
              family: "biological_plausibility",
              dataset_id: table.id,
              test: "gc_content_constant",
              sample_size: gc.length,
              statistic: sd(gc),
              contribution: 25,
              explanation: "GC content is nearly constant across records.",
              confounders_checked: ["record GC content"],
              explained_by: "Supply organism and amplicon details.",
            }),
          );
      }
      if (table.format === "fastq") {
        const quality = table.columns.find((c) => c.name === "quality");
        const meanQuality = table.columns.find((c) => c.name === "mean_quality");
        if (quality) {
          const quals = quality.raw.filter(Boolean) as string[];
          if (quals.length >= 10 && quals.every((q) => new Set(q).size === 1))
            out.push(
              evidence({
                code: "authenticity.biological_fastq_quality",
                module: "biological_plausibility",
                family: "biological_plausibility",
                dataset_id: table.id,
                test: "constant_quality_scores",
                sample_size: quals.length,
                contribution: 40,
                explanation: "Every FASTQ record has a constant quality string.",
                confounders_checked: ["quality string per record"],
                explained_by: "Supply the original FASTQ file or quality encoding.",
              }),
            );
        }
        if (meanQuality) {
          const values = meanQuality.numeric.filter((v) => v !== null) as number[];
          if (values.length >= 30 && sd(values) < 0.01)
            out.push(
              evidence({
                code: "authenticity.biological_fastq_quality_spread",
                module: "biological_plausibility",
                family: "biological_plausibility",
                dataset_id: table.id,
                test: "quality_score_spread",
                sample_size: values.length,
                statistic: sd(values),
                contribution: 25,
                explanation: "Mean quality score is nearly constant across reads.",
                confounders_checked: ["mean quality per read"],
                explained_by: "Supply the original FASTQ file.",
              }),
            );
        }
      }
    }
    const percentageColumns = table.columns.filter(
      (c) =>
        c.inferred_type === "percentage" ||
        table.config.column_rules?.[c.name]?.type === "percentage",
    );
    if (percentageColumns.length >= 2 && transformations.has("compositional")) {
      let badRows = 0;
      for (let r = 0; r < table.row_count; r++) {
        const sum = percentageColumns.reduce((a, c) => a + (c.numeric[r] ?? 0), 0);
        if (Math.abs(sum - 100) > 1) badRows++;
      }
      if (badRows)
        out.push(
          evidence({
            code: "authenticity.biological_compositional_sum",
            module: "biological_plausibility",
            family: "biological_plausibility",
            dataset_id: table.id,
            test: "compositional_percentage_sum",
            sample_size: table.row_count,
            statistic: badRows,
            direction: "inconsistent",
            contribution: 40,
            explanation: `${badRows} row(s) do not sum to 100 percent across compositional columns.`,
            confounders_checked: ["declared compositional transformation"],
            explained_by: "Supply all compositional parts or remove the declaration.",
          }),
        );
    }
  }
  return out;
}
export function metadataEvidence(
  tables: InternalTable[],
  figures: FigureResult[],
): EvidenceRecord[] {
  const out: EvidenceRecord[] = [];
  for (const table of tables) {
    if (table.formula_calls.length)
      out.push(
        evidence({
          code: "authenticity.metadata_formula_generation",
          module: "metadata",
          family: "metadata",
          dataset_id: table.id,
          test: "spreadsheet_random_formula",
          sample_size: table.formula_calls.length,
          contribution: 25,
          explanation: `Spreadsheet formula cells use random generation functions in ${table.id}. Formulas were read as cached values and were not evaluated.`,
          confounders_checked: ["cached formula values only"],
          explained_by:
            "Declare the spreadsheet generation step or supply measured source values.",
        }),
      );
    const software = table.metadata.application || table.metadata.creator;
    if (software)
      out.push(
        evidence({
          code: "authenticity.metadata_software",
          module: "metadata",
          family: "metadata",
          dataset_id: table.id,
          test: "creation_software_string",
          sample_size: 1,
          direction: "neutral",
          contribution: 0,
          explanation: `File metadata names creation software for ${table.id}. This is weak evidence and does not affect the verdict on its own.`,
          confounders_checked: ["metadata is easy to change"],
        }),
      );
  }
  for (const figure of figures) {
    const software =
      figure.metadata.producer || figure.metadata.creator || figure.metadata.Software;
    if (software)
      out.push(
        evidence({
          code: "authenticity.metadata_figure_software",
          module: "metadata",
          family: "metadata",
          figure_id: figure.id,
          test: "figure_software_string",
          sample_size: 1,
          direction: "neutral",
          contribution: 0,
          explanation: `Figure metadata names creation software for ${figure.id}. This is weak evidence and does not affect the verdict on its own.`,
          confounders_checked: ["metadata is easy to change"],
        }),
      );
  }
  return out;
}
export function familyOf(code: string): EvidenceFamily {
  if (code.includes("ai_generation")) return "ai_generation";
  if (code.includes("forensics")) return "image_forensics";
  if (code.includes("seed")) return "seed_replay";
  if (code.includes("arithmetic")) return "arithmetic_feasibility";
  if (code.includes("duplication")) return "duplication";
  if (code.includes("digits")) return "digits_rounding";
  if (code.includes("biological")) return "biological_plausibility";
  if (code.includes("figure")) return "figure_consistency";
  if (code.includes("metadata")) return "metadata";
  if (code.includes("code")) return "code_declaration";
  return "distribution";
}
export { quantile };
