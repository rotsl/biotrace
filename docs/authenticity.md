# Data authenticity check

The authenticity check is off by default. When `integrity.enabled` is
true, BioTrace examines the datasets, figures, manuscripts and code named
in the config. It looks for patterns that generated, copied or hand
written values often show, then compares the evidence with the origin the
authors declared. The check is deterministic. It makes no network calls
and it does not execute code from the checked repository.

The check cannot prove that data are real. A result of
`no_concern_detected` means the checks that could run found nothing. It
does not mean the data are genuine.

## Verdicts

| Verdict | Meaning |
| ------- | ------- |
| `insufficient_evidence` | Too few usable values, or the figure could not be read well enough. The report states what extra material would settle the question. |
| `no_concern_detected` | The checks that could run found nothing. This is not proof that the data are genuine. |
| `consistent_with_declared_origin` | The evidence matches a declared simulation or synthetic origin. |
| `synthetic_pattern_detected` | The evidence score is in the synthetic pattern band and the origin is unknown or not measured. |
| `inconsistent_with_declared_origin` | Strong evidence conflicts with a declared measured origin. |
| `manual_review_recommended` | The evidence needs a person to look at it. Thin evidence and unstable results land here. |

The evidence score runs from 0 to 100. It is an evidence index. It is not
a probability.

## Configuration

```yaml
integrity:
  enabled: true
  mode: advisory # advisory | warning | error
  declared_origin: measured # measured | simulated | synthetic | derived | mixed | unknown
  datasets:
    - id: elisa-results
      path: data/elisa_results.csv
      format: auto
      id_column: sample_id
      group_by: [condition]
      columns:
        include: [concentration, absorbance]
      column_rules:
        absorbance:
          type: continuous
          minimum: 0
          resolution: 0.001
      transformations: []
      expected_rows: 48
  figures:
    - id: figure-2
      path: figures/figure_2.svg
      type: scatter
      compare_to:
        dataset: elisa-results
        x_column: concentration
        y_column: absorbance
        group_column: condition
      x_axis:
        scale: linear
        minimum: 0
        maximum: 100
        label: Concentration
      y_axis:
        scale: linear
        minimum: 0
        maximum: 2
        label: Absorbance
  manuscripts:
    - path: manuscript/results.md
  code:
    - glob: "analysis/**/*.{R,py,jl,m,do,ipynb}"
  seed_replay:
    enabled: true
    declared_seeds: []
    common_seeds: true
    search_from: 0
    search_to: 9999
    maximum_hypotheses: 2000000
    time_budget_ms: 60000
  limits:
    maximum_file_bytes: 52428800
    maximum_rows: 1000000
    maximum_columns: 10000
    maximum_figure_pixels: 40000000
  report:
    include_extracted_points: false
    include_example_values: false
```

`declared_origin` can be set at the top level, per dataset and per
figure. The specific value wins. `mode` sets the highest severity the
check may raise. In `advisory` mode every finding is `info`. In
`warning` mode findings can reach `warning`. In `error` mode the
strongest band can reach `error`. The existing `fail-on` input still
controls whether the Action fails.

Declared `transformations` switch off or downweight the tests they
explain. The values are `rounded`, `averaged`, `normalised`,
`log_transformed`, `imputed`, `censored`, `winsorised`, `percentage`,
`compositional` and `calibrated`. For example, `averaged` explains low
replicate variance and `censored` explains repeated values at a
detection limit.

Column rules accept `type`, `minimum`, `maximum`, `resolution`,
`integer_step`, `scale_minimum`, `scale_maximum` and `unit`. Types are
`continuous`, `integer`, `count`, `percentage`, `proportion`, `likert`,
`binary`, `categorical`, `date` and `identifier`. Datasets and figures
accept `path` or `glob`. A dataset can also set `sheet`, `profile` and
`expected_rows`. A figure can set `panels`, and each axis can set
`pixel_minimum` and `pixel_maximum` when the plot area is known in
pixels.

The seed replay settings accept a `generators` list. The limits accept
`maximum_total_ms`, `maximum_dataset_ms` and `maximum_figure_ms` as
well as the size limits in the example. The defaults are 180000,
60000 and 60000 milliseconds.

## Supported formats

Datasets: CSV, TSV, semicolon separated, pipe separated and whitespace
separated text, plain text tables, JSON, JSON Lines, XLSX, ODS,
Parquet, NumPy `.npy` and `.npz`, XML tables, YAML tables, FASTA,
FASTQ, VCF, BED and GFF3 or GTF.

Parquet support covers data page v1 with plain and dictionary encoding
and uncompressed, snappy or gzip codecs. Data page v2, other codecs and
INT96 columns produce an unsupported format finding. XLSX formulas are
read as cached values only. Formulas are never evaluated. Formula cells
that call `RAND`, `RANDBETWEEN` or `NORMINV` style functions are
reported as code evidence.

These formats produce an unsupported format finding with export advice:
legacy XLS, Arrow, Feather, HDF5, H5AD, RDS, RData, SPSS `.sav`, Stata
`.dta`, SAS XPORT, MATLAB `.mat`, SQLite and DOCX. Export CSV, TSV,
XLSX or Parquet and run the check again.

Figures: PNG, JPEG, TIFF, SVG and PDF. SVG and PDF vector objects are
read where present. WebP files are recognised, but pixel decoding is
not available, so extraction abstains and the report asks for PNG,
TIFF, SVG or PDF. Progressive JPEG files may fail to decode. TIFF
support covers uncompressed and PackBits data.

Figure types are `scatter`, `bar`, `line`, `box`, `histogram`,
`heatmap`, `volcano` and `kaplan_meier`, or `auto`. Volcano and MA
plots are read as scatter plots. Kaplan-Meier curves are read by line
tracing. Heatmap cell values are relative unless a colour scale
calibration is supplied in config axis ranges. Light heatmap cells
close to the background colour can be missed.

## Figure extraction

Each extracted point has an x value, a y value, x and y uncertainty, a
series, a panel, pixel coordinates, an extraction method and a
confidence value. Tests that use extracted points allow for the
extraction uncertainty. Digit and decimal place tests do not run on
extracted values.

Axis calibration comes from config axis ranges, from vector tick labels
in SVG, or from pixel positions in config. No OCR engine is bundled.
When tick labels cannot be read and config gives no calibration, points
are reported in relative axis coordinates, absolute values are marked
unavailable, and only the tests that work on relative values run. The
report states the config that would enable the rest.

When `compare_to` is set, the report states how many figure points
match dataset rows within tolerance, how many figure points have no
dataset match, how many dataset rows are missing from the figure, and
whether the figure count matches the dataset count. A mismatch is a
consistency finding. It is not synthetic evidence on its own.

Extracted points are written to a CSV next to the report only when
`report.include_extracted_points` is true. The default is false. The
figure-only example config shows the option. When it is true, the
report gives the CSV path in `extracted_points_path`, and the figure
summary still gives the extracted point count, calibration source and
median extraction uncertainty. Raw
rows and extracted points never appear in the pull request comment.
Example values appear in the JSON report only when
`report.include_example_values` is true, capped at three per evidence
record.

Dataset summaries give `columns` and `selected_columns` as the number
of columns selected for checking, and `file_columns` as the number of
columns in the file. Footnote markers are stripped only from cells
that are otherwise numeric, so sample IDs keep their suffixes.

When subgroups of one column sit on sharply different measurement
grids, for example multiples of 0.125 in one group and arbitrary
0.001 values in another, the report carries resolution heterogeneity
evidence in the digits and rounding family. It is advisory evidence.
Different instruments or rounding rules can produce it.

## Seed replay

Seed replay tests whether the supplied values are the output of a known
random number generator with a known or searchable seed. Setting a seed
is normal practice for simulation, resampling, train and test splits
and reproducible analysis. A seed on its own is not a concern. It
becomes evidence only when the supplied values replay from that seed
under a stated generator and transformation, and the declared origin
says the values were measured.

Generators in the search: Python `random`, NumPy legacy `RandomState`,
NumPy `Generator` with PCG64 and PCG64DXSM, R Mersenne-Twister, and
the seeded JavaScript generators mulberry32, splitmix32, xoshiro128,
xoshiro256, sfc32, jsf32, the glibc and MSVC linear congruential
generators, and Java `Random`. Julia and MATLAB generators are not in
the search. The simple JavaScript generators are seeded from the
integer seed directly, with splitmix32 used to fill multi-word state
where the generator needs it. A different seeding convention in user
code will not replay.

The search order is declared seeds first, then common seeds, then the
configured range at offset 0. Declared and common seeds are tested
against every generator in the list. The range search uses Python
`random`, NumPy legacy `RandomState`, NumPy PCG64, R Mersenne-Twister
and mulberry32, unless `generators` is set in config.

Normal, uniform, exponential and lognormal values are searched by
affine standardised-sequence replay. For each generator and seed, the
standardised sequence `z` is generated once and the values are fitted
as `x = mu + sigma * z` with `sigma > 0`. Fitted `mu` and `sigma` are
then rounded to 0 to 4 decimal places, with neighbours, and a match
counts only when regenerating `mu + sigma * z` reproduces every value
within its rounding or extraction interval. Parameters do not need to
sit on a round grid. The evidence record gives the generator, seed,
offset, fitted `mu`, fitted `sigma`, `n`, rounding unit, maximum
residual, RMSE and exact-match status. Integers, choice from a small
set, permutations, and binomial, Poisson, gamma and beta values have
no two-parameter affine standardised form, so they keep
parameter-grid hypotheses, with rounding, clipping, truncation and
stream offset variants for declared seeds. Reversed and sorted
order variants are not searched in affine replay or legacy grid
replay; both forms search values as supplied. Legacy grid hypotheses
run after affine replay; in the seed
range they use the remaining hypothesis budget, and the searched
space states when they stopped early.

The search covers whole selected columns, subsequences split by
low-cardinality categorical group columns from the same file, and
interleaved odd and even row-position subsequences. Unique ID columns
are not used for splits. A subsequence match names the group value or
the row positions, so evidence can be localised to part of a column.

Every hypothesis is counted. The count is reported and used in the
evidence calculation. The report states the searched space and
whether the defined coverage completed (`coverage_complete`). When a
budget stops the search before the defined coverage completes, the
report carries incomplete-coverage evidence and the verdict is not a
clean `no_concern_detected`: it becomes `insufficient_evidence`
unless other evidence already gives a stronger verdict. A search that
stops after a decisive match states that in the searched space.

Match strength is scored in bits. Net bits are match bits minus the
log base 2 of the number of hypotheses searched. Below 20 net bits is
a note only. From 20 to 30 net bits needs manual review. From 30 to
50 net bits is a strong synthetic pattern. Above 50 net bits is near
decisive replay evidence. Small integer and Likert values carry few
bits each, so they need long matches. A replay match on figure points
uses extraction intervals, so it carries fewer bits than the same
match on raw data.

A seed match shows generation under a stated hypothesis. It does not
show intent. When no replay matches, the report states that the search
found no match in the space searched. A different generator, seed or
transform may have been used. Hand written data with realistic noise
may pass. Generated data with a generator or transform outside the
search space may pass.

### Native replay and transform hypotheses

A replay match is exact only for the stated generator, seed,
distribution form and transform. Native API replay means the
standardised sequence is the one the named library API consumes.
Transform hypotheses apply a stated function to the generator
uniform or normal sequence; they do not claim the library API
works that way.

Native exact forms in the search: Python `random.gauss` and
`random.expovariate` and `random.random`; NumPy legacy
`RandomState` normal, uniform, exponential and lognormal; NumPy
PCG64 and PCG64DXSM normal, uniform and lognormal; R `rnorm`,
`runif` and `rlnorm`; Java `nextGaussian` and `nextDouble`.
Python `normalvariate` is a different algorithm and is not
claimed. NumPy PCG exponential uses a ziggurat algorithm and R
`rexp` uses an Ahrens-Dieter algorithm; neither is native exact
replay here. Java and the seeded JavaScript generators have no
native exponential API. For those combinations the search tests
exponential transform hypotheses, `-log(1-U)` and `-log(U)`
applied to the uniform sequence, and the report lists them in
`unsupported_combinations`. A transform match shows the values
follow that transform of that generator sequence. It does not
show the library exponential API produced them.

Discrete and shape distributions (integers, choice, permutation,
binomial, Poisson, gamma, beta) are parameter-grid transform
hypotheses, except Python `random.sample` and R `sample`
permutation forms, which are searched in their native form for
declared seeds. They are not claimed as native API replay in
general.

The seed replay object gives `stop_reason`: `complete` when the
defined coverage finished, `decisive_match` when a decisive match
stopped the search early, `budget_exhausted` when a hypothesis or
time budget stopped it, `series_limit` when the cap left series
unsearched, and `not_run` when the check was disabled.
`coverage_complete` is true only for `complete`.

Figure extraction uncertainty is in axis units when
`absolute_values` is true, and in normalised 0 to 1 axis fractions
when it is false. `median_extraction_uncertainty` is the median
nominal y uncertainty from pixel conversion. It is not a measured
extraction error, and plot-area detection error can be larger.


Near-match evidence is weak evidence. A near match is never an
exact match and never stops the search decisively. For normal,
uniform and exponential forms the maximum residual must be at
most `max(2 * max(tolerance), 0.02 * abs(sigmaFit))` and the RMSE
at most `max(2 * max(tolerance), 0.005 * abs(sigmaFit))`, where
`tolerance` is the per-value rounding or extraction interval and
`sigmaFit` is the fitted scale. For lognormal forms, fitted in log
space, the limits are `max(1e-6, 0.02 * abs(sigmaFit))` and
`max(1e-6, 0.005 * abs(sigmaFit))`. Reversed and sorted orders are
not searched; values are searched as supplied, so a reversed or
sorted column does not produce a replay alarm from order alone.

`median_extraction_uncertainty` is the median of the per-point
nominal y uncertainties. Each per-point uncertainty is a nominal
1.5-pixel conversion interval: in axis units when
`absolute_values` is true, in normalised 0 to 1 axis fractions
when it is false. It is not a measured extraction error and does
not include plot-area detection error.


## Reviewer use

A reviewer can run BioTrace against a public repository or
supplementary files without changing them. Point the config at the
datasets, figures, manuscript and code supplied with the paper,
set `integrity.enabled: true`, and read the report. The report
states the verdict, the evidence, the seed replay coverage
fraction and stop reason, and an attestation object with the
config hash, commit SHA, report content hash and lineage output
hashes. These hashes help compare the report with the stated config
and outputs; they do not authenticate the report or verify the commit.
The search covers at most 16 series. If more are available, the report
marks coverage incomplete and states how many series were searched.
To check the report content hash, remove the top-level `generated_at`
and `attestation` fields and hash the UTF-8 bytes of compact
`JSON.stringify()` output. Property order affects the hash.

The check does not prove data are real, and it does not prove a
paper is wrong. Exact seed replay shows values follow a stated
generator hypothesis. Arithmetic feasibility evidence can identify
reported numbers that cannot all hold. A missing lineage link can
leave an output or claim untraceable to its inputs. Limited evidence
may lead to `insufficient_evidence` or `manual_review_recommended`.

## Scoring

Evidence is grouped by family: seed replay, arithmetic feasibility,
duplication, distribution, digits and rounding, biological
plausibility, figure consistency, metadata and code declaration. Each
family has a cap. Seed replay caps at 100, arithmetic feasibility at
95, duplication at 75, figure consistency at 55, distribution at 45,
biological plausibility at 45, digits and rounding at 35, code
declaration at 20 and metadata at 15. Later records in a family are
discounted because they often share the same values. Families are
combined with diminishing returns.

Distribution, digit and metadata evidence together cannot reach the
top band without duplication, replay or feasibility evidence. A weak
score from one family alone does not earn a manual review. A
leave-one-family-out check marks the result unstable when removing one
family changes the verdict band, and the verdict drops to
`manual_review_recommended` unless the remaining evidence is seed
replay or arithmetic impossibility.

P values are corrected within each family with Benjamini-Hochberg q
values. Both p and q are reported. Sample size gates apply. Distribution
tests need at least 30 values. Terminal digit tests need at least 50
values. Benford checks need at least 100 positive values spanning at
least two orders of magnitude, and they do not run on percentages,
bounded scales or assigned numbers. Below a gate, the test abstains.

Arithmetic impossibility shows inconsistency in a reported summary. It
does not show how the values were produced. The report keeps those
verdicts separate.

Every report lists confounders that were checked and confounders that
could not be checked. Strong findings state the evidence that would
resolve them, such as raw instrument files, the analysis script, the
seed and simulation code, or the unrounded table.

## Labels and outputs

One authenticity label applies at a time: `authenticity:no-concern`,
`authenticity:manual-review`, `authenticity:synthetic-pattern`,
`authenticity:inconsistent` or `authenticity:insufficient-evidence`.
The label is removed when the check is disabled.

The Action outputs `authenticity-verdict` and `authenticity-score` are
set on every run. When the check is off, the verdict output is
`disabled` and the score output is `0`. The JSON report always
contains an `authenticity` object. When the check is off, the object
has `enabled: false` and empty lists. The reproducibility score is
unchanged. Authenticity is a separate score.

## Privacy and safety

Code from the checked repository is parsed as text. It is never
executed. R, Python, Julia, MATLAB, Stata, SPSS, shell scripts,
notebooks, Excel macros and Excel formulas are never run. SVG script
is never rendered and external references in SVG and PDF are never
followed. Path traversal and symlink escape protection applies to
every configured path. Secret redaction runs before report text is
written.

The optional AI feature stays advisory. It cannot change the
authenticity verdict or score. Raw datasets, extracted figure points
and manuscript text from this feature are not sent to it, and
authenticity findings are excluded from its input.

Manuscript and caption handling is limited to extracting numbers and
stated facts, such as a statement that data were simulated. Figure
text is read only for axis labels, tick labels, panel labels, series
labels and numbers.

## Responding to a finding

As an author, supply the material the finding asks for. Raw instrument
files settle most questions about measured data. The analysis script
with its seed settles questions about simulated data. An unrounded
table settles questions about reported means and spreads. If a
transformation explains the pattern, declare it in config. If the
declared origin was wrong, correct it.

As a reviewer, treat the verdict as a request for material, not as a
conclusion about the authors. Ask for the raw files, the script or the
unrounded table named in the report. A declared simulation that
replays from its seed is a consistent result and needs no action.

## Limits

The check cannot prove data are real. A seed match shows generation
under a stated hypothesis and not intent. Hand written data with
realistic noise may pass. Generated data with a generator or transform
outside the search space may pass. Figure extraction adds uncertainty
that weakens every test that uses it. Metadata evidence is weak and
easy to change, so its contribution is capped. When evidence is thin,
the check abstains and states what extra material would settle the
question.
