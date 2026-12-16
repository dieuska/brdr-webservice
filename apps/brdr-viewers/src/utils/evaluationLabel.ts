// Human-readable (Dutch) labels for brdr's Evaluation enum. The API returns the
// raw enum text, e.g. "Evaluation.TO_CHECK_PREDICTION_FULL" or "to_check_prediction_full".
const EVALUATION_LABELS: Record<string, string> = {
  EQUALITY_BY_ID_AND_FULL_REFERENCE: "Gelijk (zelfde ID, volledige referentie)",
  EQUALITY_BY_ID: "Gelijk (zelfde ID)",
  EQUALITY_BY_FULL_REFERENCE: "Gelijk (volledige referentie)",
  PREDICTION_UNIQUE: "Unieke voorspelling",
  PREDICTION_UNIQUE_AND_FULL_REFERENCE: "Unieke voorspelling, volledige referentie",
  PREDICTION_UNIQUE_FULL: "Unieke voorspelling, volledige referentie",
  TO_CHECK_PREDICTION_FULL: "Nakijken: voorspelling met volledige referentie",
  TO_CHECK_PREDICTION_MULTI: "Nakijken: meerdere voorspellingen",
  TO_CHECK_PREDICTION_MULTI_FULL: "Nakijken: meerdere voorspellingen, volledige referentie",
  TO_CHECK_ORIGINAL: "Nakijken: origineel behouden",
  TO_CHECK_NO_PREDICTION: "Nakijken: geen voorspelling",
  NOT_EVALUATED: "Niet geëvalueerd",
  NO_CHANGE: "Geen wijziging",
};

export function evaluationLabel(raw: string | null | undefined, fallback = "Onbekend"): string {
  if (!raw) return fallback;
  const key = raw.replace(/^Evaluation\./, "").trim().toUpperCase();
  return EVALUATION_LABELS[key] ?? key.replace(/_/g, " ").toLowerCase();
}

// brdr's prediction score runs from 0 to 100. Show it the same way everywhere.
export function formatScore(score: number | null | undefined): string {
  if (score === null || score === undefined || !Number.isFinite(score)) return "—";
  return `${score >= 10 || score === 0 ? score.toFixed(0) : score.toFixed(1)}%`;
}
