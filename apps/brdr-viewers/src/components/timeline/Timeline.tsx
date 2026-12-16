import { DistanceTimeline } from "./DistanceTimeline";
import { formatScore } from "../../utils/evaluationLabel";
import "./Timeline.css";

interface Props {
  stepIndex: number;
  stepKey: string;
  steps: string[];
  diffMetric: "area" | "length" | "count";
  isPredictionStep: boolean;
  currentPredictionScore: number;
  values: number[];
  predictionFlags: boolean[];
  predictionStepKeys: string[];
  onStepChange: (index: number) => void;
  onPreviousPrediction: () => void;
  onNextPrediction: () => void;
  hasPreviousPrediction: boolean;
  hasNextPrediction: boolean;
  onApply: () => void;
  onReset: () => void;
  canApply: boolean;
  canReset: boolean;
}

const METRIC_TEXT = {
  area: { label: "Verschil in oppervlakte", unit: "m²", axis: "verschil in oppervlakte" },
  length: { label: "Verschil in lengte", unit: "m", axis: "verschil in lengte" },
  count: { label: "Verschil in punten", unit: "", axis: "verschil in punten" },
} as const;

export function Timeline({
  stepIndex,
  stepKey,
  steps,
  diffMetric,
  isPredictionStep,
  currentPredictionScore,
  values,
  predictionFlags,
  predictionStepKeys,
  onStepChange,
  onPreviousPrediction,
  onNextPrediction,
  hasPreviousPrediction,
  hasNextPrediction,
  onApply,
  onReset,
  canApply,
  canReset,
}: Props) {
  const predictionCount = predictionStepKeys.length;
  const currentDiffValue = values[stepIndex] ?? 0;
  const metric = METRIC_TEXT[diffMetric];

  return (
    <div className="timeline">
      <div className="timeline-inner">
        <div className="workflow-title">Stap 2. Kies een voorstel</div>
        <p className="timeline-help">
          BRDR lijnt de geometrie uit voor elke relevante afstand en toont hoeveel ze daarbij verandert.
          Waar de curve vlak blijft, ligt een stabiel resultaat: een <strong>voorspelling</strong>.
        </p>
        <details className="timeline-explainer">
          <summary>Hoe lees je deze grafiek?</summary>
          <ul>
            <li><strong>Relevante afstand</strong> (horizontaal): hoe ver BRDR mag afwijken van je geometrie om aan te sluiten op de referentie.</li>
            <li><strong>Verschil</strong> (verticaal): hoeveel de uitgelijnde geometrie verschilt van je origineel.</li>
            <li><strong>Voorspelling</strong> (groene ring): een afstand waar het resultaat over een bereik gelijk blijft. Dat is meestal een goede keuze.</li>
            <li><strong>Betrouwbaarheid</strong>: hoe stabiel die voorspelling is, van 0 tot 100%.</li>
          </ul>
        </details>
        <div className="timeline-summary">
          <div className="timeline-summary-card">
            <span className="timeline-summary-label">Relevante afstand</span>
            <strong>{stepKey} m</strong>
          </div>
          <div className="timeline-summary-card">
            <span className="timeline-summary-label">Voorspellingen</span>
            <strong>{predictionCount}</strong>
          </div>
          <div className="timeline-summary-card">
            <span className="timeline-summary-label">{metric.label}</span>
            <strong>
              {currentDiffValue.toFixed(diffMetric === "count" ? 0 : 2)}
              {metric.unit && ` ${metric.unit}`}
            </strong>
          </div>
        </div>
        <div className="chart-section">
          <div className="chart-frame">
            <DistanceTimeline
              values={values}
              predictionFlags={predictionFlags}
              activeIndex={stepIndex}
              onStepChange={onStepChange}
              stepLabels={steps}
              yLabel={metric.unit ? `${metric.axis} (${metric.unit})` : metric.axis}
            />
          </div>
        </div>

        <div className="slider-wrapper">
          <div className="slider-labels">
            <span>Gekozen afstand</span>
            <span>
              {stepKey} m
              {isPredictionStep && (
                <strong className="prediction-badge">voorspelling</strong>
              )}
            </span>
          </div>
          <div className="prediction-score-row">
            <span>Betrouwbaarheid</span>
            <strong>{isPredictionStep ? formatScore(currentPredictionScore) : "—"}</strong>
          </div>
        </div>

        <div className="prediction-nav">
          <button
            type="button"
            onClick={onPreviousPrediction}
            disabled={!hasPreviousPrediction}
          >
            Vorige voorspelling
          </button>
          <button
            type="button"
            onClick={onNextPrediction}
            disabled={!hasNextPrediction}
          >
            Volgende voorspelling
          </button>
        </div>

        <div className="prediction-steps">
          <span>Voorspellingen:</span>
          <span>
            {predictionStepKeys.length > 0
              ? predictionStepKeys.map((step) => `${step} m`).join(", ")
              : "geen"}
          </span>
        </div>

        <p className="timeline-help timeline-help-actions">
          "Resultaat overnemen" vervangt je geometrie door het gekozen resultaat. "Ongedaan maken" zet het origineel terug.
        </p>
        <div className="apply-actions">
          <button type="button" onClick={onApply} disabled={!canApply}>
            Resultaat overnemen
          </button>
          <button type="button" onClick={onReset} disabled={!canReset}>
            Ongedaan maken
          </button>
        </div>
      </div>
    </div>
  );
}
