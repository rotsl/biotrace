import type {
  AuthenticityVerdict,
  DeclaredOrigin,
  EvidenceFamily,
  EvidenceRecord,
} from "./types";
import { benjaminiHochberg } from "./stats";

// Family caps keep correlated tests from outweighing exact replay or
// arithmetic impossibility. Metadata is capped low because it is easy
// to change. Distribution, digits and metadata together cannot reach
// the top band without duplication, replay or feasibility evidence.
export const FAMILY_CAPS: Record<EvidenceFamily, number> = {
  seed_replay: 100,
  arithmetic_feasibility: 95,
  duplication: 75,
  distribution: 45,
  digits_rounding: 35,
  biological_plausibility: 45,
  figure_consistency: 55,
  metadata: 15,
  code_declaration: 20,
  image_forensics: 55,
  ai_generation: 40,
};
export function applyQValues(records: EvidenceRecord[]): EvidenceRecord[] {
  const families = new Map<EvidenceFamily, EvidenceRecord[]>();
  for (const record of records) {
    if (!families.has(record.family)) families.set(record.family, []);
    families.get(record.family)!.push(record);
  }
  for (const group of families.values()) {
    const q = benjaminiHochberg(group.map((r) => r.p_value ?? null));
    group.forEach((record, i) => {
      record.q_value = q[i] ?? null;
      if (record.q_value !== null && record.q_value > 0.05 && record.contribution > 0)
        record.contribution = Math.min(record.contribution, 10);
    });
  }
  return records;
}
export function familyScores(records: EvidenceRecord[]): Map<EvidenceFamily, number> {
  const grouped = new Map<EvidenceFamily, EvidenceRecord[]>();
  for (const record of records) {
    if (record.direction === "neutral" || record.direction === "supports_declared")
      continue;
    if (!grouped.has(record.family)) grouped.set(record.family, []);
    grouped.get(record.family)!.push(record);
  }
  const scores = new Map<EvidenceFamily, number>();
  for (const [family, group] of grouped) {
    const sorted = [...group].sort((a, b) => b.contribution - a.contribution);
    let score = 0;
    sorted.forEach((record, index) => {
      // Discount later records in a family because they often share values.
      score += record.contribution * (index === 0 ? 1 : index === 1 ? 0.35 : 0.15);
    });
    scores.set(family, Math.min(FAMILY_CAPS[family], score));
  }
  return scores;
}
export function combineScores(scores: Map<EvidenceFamily, number>): number {
  const values = [...scores.values()].sort((a, b) => b - a);
  if (!values.length) return 0;
  let combined = values[0]!;
  for (const value of values.slice(1))
    combined += (100 - combined) * (value / 100) * 0.45;
  const hasStrongFamily =
    (scores.get("seed_replay") ?? 0) >= 70 ||
    (scores.get("arithmetic_feasibility") ?? 0) >= 70 ||
    (scores.get("duplication") ?? 0) >= 60;
  if (!hasStrongFamily) {
    const weakOnly = [...scores.keys()].every((family) =>
      ["distribution", "digits_rounding", "metadata"].includes(family),
    );
    if (weakOnly) combined = Math.min(combined, 69);
    else combined = Math.min(combined, 89);
  }
  return Math.round(Math.max(0, Math.min(100, combined)));
}
export function verdictForScore(
  score: number,
  origin: DeclaredOrigin,
  enoughEvidence: boolean,
  consistentDeclared: boolean,
): AuthenticityVerdict {
  if (consistentDeclared) return "consistent_with_declared_origin";
  if (!enoughEvidence) return "insufficient_evidence";
  if (score < 20) return "no_concern_detected";
  if (score < 40) return "manual_review_recommended";
  if (score < 70) return "manual_review_recommended";
  if (score < 90) return "synthetic_pattern_detected";
  return origin === "measured"
    ? "inconsistent_with_declared_origin"
    : "synthetic_pattern_detected";
}
export interface ScoringResult {
  score: number;
  verdict: AuthenticityVerdict;
  stability: "stable" | "unstable" | "not_applicable";
  family_scores: Record<string, number>;
}
export function scoreEvidence(
  records: EvidenceRecord[],
  origin: DeclaredOrigin,
  enoughEvidence: boolean,
  consistentDeclared: boolean,
): ScoringResult {
  const scores = familyScores(records);
  let score = combineScores(scores);
  let verdict = verdictForScore(score, origin, enoughEvidence, consistentDeclared);
  // A weak score from one family alone does not earn a manual review.
  if (verdict === "manual_review_recommended" && score < 40) {
    const agreeing = [...scores.values()].filter((v) => v >= 10).length;
    if (agreeing < 2) verdict = "no_concern_detected";
  }
  let stability: ScoringResult["stability"] = enoughEvidence
    ? "stable"
    : "not_applicable";
  if (enoughEvidence && !consistentDeclared && scores.size > 1) {
    for (const family of scores.keys()) {
      const reduced = new Map(scores);
      reduced.delete(family);
      const reducedScore = combineScores(reduced);
      const reducedVerdict = verdictForScore(reducedScore, origin, true, false);
      const band = (v: AuthenticityVerdict): number =>
        v === "no_concern_detected" ? 0 : v === "manual_review_recommended" ? 1 : 2;
      if (band(reducedVerdict) !== band(verdict)) {
        const remainingStrong =
          (reduced.get("seed_replay") ?? 0) >= 70 ||
          (reduced.get("arithmetic_feasibility") ?? 0) >= 70;
        if (!remainingStrong && band(verdict) > 1) {
          stability = "unstable";
          verdict = "manual_review_recommended";
          score = Math.min(score, 69);
        } else if (!remainingStrong) stability = "unstable";
      }
    }
  }
  if (consistentDeclared) score = Math.min(score, 19);
  return {
    score,
    verdict,
    stability,
    family_scores: Object.fromEntries(
      [...scores.entries()].map(([k, v]) => [k, Math.round(v * 10) / 10]),
    ),
  };
}
export function labelForVerdict(verdict: AuthenticityVerdict): string {
  switch (verdict) {
    case "no_concern_detected":
    case "consistent_with_declared_origin":
      return "authenticity:no-concern";
    case "manual_review_recommended":
      return "authenticity:manual-review";
    case "synthetic_pattern_detected":
      return "authenticity:synthetic-pattern";
    case "inconsistent_with_declared_origin":
      return "authenticity:inconsistent";
    case "insufficient_evidence":
      return "authenticity:insufficient-evidence";
  }
}
export function severityForVerdict(
  verdict: AuthenticityVerdict,
  score: number,
  mode: "advisory" | "warning" | "error",
): "info" | "warning" | "error" {
  if (mode === "advisory") return "info";
  if (verdict === "no_concern_detected" || verdict === "consistent_with_declared_origin")
    return "info";
  if (mode === "error" && score >= 90 && verdict === "inconsistent_with_declared_origin")
    return "error";
  if (score >= 40 || verdict === "manual_review_recommended") return "warning";
  return "info";
}
