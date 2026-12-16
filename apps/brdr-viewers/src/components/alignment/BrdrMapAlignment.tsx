import { useEffect, useMemo, useRef, useState } from "react";
import { GRB_REFERENCE_LAYER_OPTIONS } from "../../data/grbReferenceLayerOptions";
import { useBrdrState } from "../../state/useBrdrState";
import type { Geometry } from "../../types/brdr";
import { evaluationLabel, formatScore } from "../../utils/evaluationLabel";
import {
  formatNumber,
  geometryArea,
  geometryKind,
  geometryLength,
} from "../../utils/geometryMeasure";
import MapView from "../map/MapView";
import {
  BASE_LAYER_BRK_LUCHTFOTO,
  BASE_LAYER_BRK_PDOK,
  BASE_LAYER_GRB_COLOR,
  BASE_LAYER_GRB_GRAY,
  BASE_LAYER_OSM,
} from "../map/layers/baseLayers";
import {
  assertSupportedCrs,
  type BrdrAlignmentParams,
  type BrdrSupportedCrs,
} from "./contracts";
import "./BrdrMapAlignment.css";

/*
 * Map-filling alignment view with one floating panel, shared by both MFE variants:
 * - "chart": mini chart of the difference per relevant distance plus a slider;
 * - "compact": only the predictions as chips.
 * Changing a setting recalculates automatically (debounced).
 */

export interface BrdrMapAlignmentProps {
  variant: "chart" | "compact";
  crs: BrdrSupportedCrs;
  inputGeometry: Geometry;
  initialRequestParams?: Partial<BrdrAlignmentParams>;
  onApplyAlignedGeometry?: (geometry: Geometry) => void;
  onLoadingChange?: (loading: boolean) => void;
  onErrorChange?: (message: string | null) => void;
}

const OPEN_DOMAIN_OPTIONS: [string, string][] = [
  ["SNAP_ALL_SIDE", "Snappen aan alle zijden"],
  ["SNAP_INNER_SIDE", "Snappen aan binnenzijde"],
  ["AS_IS", "Open domein behouden"],
  ["EXCLUDE", "Open domein uitsluiten"],
];
const SNAP_OPTIONS: [string, string][] = [
  ["PREFER_VERTICES", "Voorkeur voor hoekpunten"],
  ["ONLY_VERTICES", "Alleen hoekpunten"],
  ["PREFER_ENDS_AND_ANGLES", "Voorkeur voor uiteinden en hoeken"],
  ["NO_PREFERENCE", "Geen voorkeur"],
];
const FULL_REFERENCE_OPTIONS: [string, string][] = [
  ["prefer_full_reference", "Voorkeur voor volledige referentie"],
  ["only_full_reference", "Alleen volledige referentie"],
  ["no_full_reference", "Geen volledige referentie"],
];
const PROCESSOR_OPTIONS: [string, string][] = [
  ["AlignerGeometryProcessor", "Standaard (vlakken)"],
  ["NetworkGeometryProcessor", "Netwerk (lijnen)"],
  ["TopologyProcessor", "Topologie (aangrenzende vlakken)"],
  ["SnapGeometryProcessor", "Snap"],
  ["DieussaertGeometryProcessor", "Dieussaert"],
];

const METRIC_LABEL = { area: "oppervlakte", length: "lengte", count: "aantal punten" } as const;
const METRIC_UNIT = { area: "m²", length: "m", count: "" } as const;

function geometrySignature(geometry: Geometry | null): string {
  return geometry ? JSON.stringify(geometry) : "null";
}

function DistanceChart({
  steps,
  values,
  predictionByStep,
  selectedIndex,
  onSelect,
}: {
  steps: string[];
  values: number[];
  predictionByStep: Record<string, boolean>;
  selectedIndex: number;
  onSelect: (index: number) => void;
}) {
  const W = 320, H = 108, L = 36, B = 18, T = 8, R = 8;
  const xs = steps.map(Number);
  const xMax = Math.max(...xs, 0) || 1;
  const yMax = Math.max(...values, 0) || 1;
  const X = (v: number) => L + (v / xMax) * (W - L - R);
  const Y = (v: number) => H - B - (v / yMax) * (H - B - T);
  const path = xs.map((x, i) => `${i ? "L" : "M"}${X(x).toFixed(1)},${Y(values[i] ?? 0).toFixed(1)}`).join("");
  const selX = X(xs[selectedIndex] ?? 0);

  return (
    <svg className="bma-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Verschil per relevante afstand">
      <line x1={L} y1={H - B} x2={W - R} y2={H - B} className="bma-chart-axis" />
      <line x1={L} y1={T} x2={L} y2={H - B} className="bma-chart-axis" />
      <text x={L - 5} y={T + 8} textAnchor="end">{formatNumber(yMax, yMax < 10 ? 1 : 0)}</text>
      <text x={L - 5} y={H - B} textAnchor="end">0</text>
      <text x={L} y={H - 4}>0 m</text>
      <text x={W - R} y={H - 4} textAnchor="end">{formatNumber(xMax, 1)} m</text>
      <line x1={selX} y1={T} x2={selX} y2={H - B} className="bma-chart-selected" />
      <path d={path} className="bma-chart-line" />
      {steps.map((step, i) => {
        const isPrediction = predictionByStep[step] ?? false;
        return (
          <circle
            key={step}
            cx={X(xs[i])}
            cy={Y(values[i] ?? 0)}
            r={isPrediction ? 5 : 2.6}
            className={isPrediction ? "is-prediction" : undefined}
            onClick={() => onSelect(i)}
          >
            <title>{`${formatNumber(xs[i], 1)} m · verschil ${formatNumber(values[i], 1)}`}</title>
          </circle>
        );
      })}
    </svg>
  );
}

export function BrdrMapAlignment({
  variant,
  crs,
  inputGeometry: externalInputGeometry,
  initialRequestParams,
  onApplyAlignedGeometry,
  onLoadingChange,
  onErrorChange,
}: BrdrMapAlignmentProps) {
  assertSupportedCrs(crs);

  const state = useBrdrState({
    crs,
    initialGeometry: externalInputGeometry,
    initialRequestParams,
  });
  const {
    steps,
    values,
    currentStep,
    stepKey,
    stepIndex,
    predictionByStep,
    predictionScoreByStep,
    evaluationByStep,
    lastDurationMs,
    diffMetric,
    loading,
    error,
    requestParams,
    updateRequestParam,
    inputGeometry,
    updateInputGeometry,
    calculateForCurrentGeometry,
    calculateForInputGeometry,
    applyCurrentStepToInputGeometry,
    resetAppliedInputGeometry,
    hasAppliedInputGeometry,
    setStepIndex,
  } = state;

  const [collapsed, setCollapsed] = useState(false);
  const [showReference, setShowReference] = useState(true);
  const lastExternalGeometryRef = useRef(geometrySignature(externalInputGeometry));

  useEffect(() => onLoadingChange?.(loading), [loading, onLoadingChange]);
  useEffect(() => onErrorChange?.(error), [error, onErrorChange]);

  // A new geometry from the host replaces the input and recalculates.
  useEffect(() => {
    const signature = geometrySignature(externalInputGeometry);
    if (signature === lastExternalGeometryRef.current) return;
    lastExternalGeometryRef.current = signature;
    const next = structuredClone(externalInputGeometry);
    updateInputGeometry(next);
    void calculateForInputGeometry(next);
  }, [calculateForInputGeometry, externalInputGeometry, updateInputGeometry]);

  // Recalculate automatically when a setting changes, like the Leuven 3D viewer does.
  const runRef = useRef(calculateForCurrentGeometry);
  useEffect(() => {
    runRef.current = calculateForCurrentGeometry;
  });
  const paramsSignature = JSON.stringify(requestParams ?? {});
  const lastParamsSignatureRef = useRef(paramsSignature);
  useEffect(() => {
    if (paramsSignature === lastParamsSignatureRef.current) return;
    lastParamsSignatureRef.current = paramsSignature;
    const max = Number(requestParams?.max_relevant_distance);
    const step = Number(requestParams?.relevant_distance_step ?? 0.2);
    if (!(max > 0 && max <= 25 && step >= 0.1 && step <= 5)) return;
    const timer = window.setTimeout(() => void runRef.current(), 450);
    return () => window.clearTimeout(timer);
  }, [paramsSignature, requestParams?.max_relevant_distance, requestParams?.relevant_distance_step]);

  const predictions = useMemo(
    () => steps.map((step, index) => ({ step, index })).filter(({ step }) => predictionByStep[step]),
    [predictionByStep, steps]
  );

  const isWfsReference = requestParams?.reference_loader === "wfs";
  const showGrbOverlay = !requestParams?.reference_loader || requestParams.reference_loader === "grb";
  const baseLayerVisibility = showGrbOverlay
    ? undefined
    : {
        [BASE_LAYER_OSM]: false,
        [BASE_LAYER_GRB_COLOR]: false,
        [BASE_LAYER_GRB_GRAY]: false,
        [BASE_LAYER_BRK_LUCHTFOTO]: true,
        [BASE_LAYER_BRK_PDOK]: true,
      };

  const maxDistance = Number(requestParams?.max_relevant_distance ?? 10);
  const distanceStep = Number(requestParams?.relevant_distance_step ?? 0.2);
  const hasResult = steps.length > 0 && currentStep !== null;
  // The host's geometry is the original: "Resultaat overnemen" only changes the local input.
  const originalGeometry = externalInputGeometry;
  const kind = geometryKind(originalGeometry);
  const unit = METRIC_UNIT[diffMetric];

  const detailRows: [string, string][] = [];
  if (hasResult && currentStep) {
    const isPrediction = predictionByStep[stepKey] ?? false;
    detailRows.push(["Relevante afstand", `${formatNumber(Number(stepKey), 1)} m`]);
    detailRows.push([
      "Voorspelling",
      isPrediction ? `★ ja · betrouwbaarheid ${formatScore(predictionScoreByStep[stepKey])}` : "nee, tussenstap",
    ]);
    detailRows.push(["Evaluatie", evaluationLabel(evaluationByStep[stepKey], "–")]);
    detailRows.push([
      `Verschil (${METRIC_LABEL[diffMetric]})`,
      `${formatNumber(values[stepIndex], diffMetric === "count" ? 0 : 1)} ${unit}`.trim(),
    ]);
    if (kind === "polygon") {
      detailRows.push([
        "Oppervlakte",
        `${formatNumber(geometryArea(originalGeometry), 1)} → ${formatNumber(geometryArea(currentStep.result), 1)} m²`,
      ]);
      detailRows.push([
        "Erbij / eraf",
        `+${formatNumber(geometryArea(currentStep.result_diff_plus), 1)} / −${formatNumber(geometryArea(currentStep.result_diff_min), 1)} m²`,
      ]);
    } else if (kind === "line") {
      detailRows.push([
        "Lengte",
        `${formatNumber(geometryLength(originalGeometry), 1)} → ${formatNumber(geometryLength(currentStep.result), 1)} m`,
      ]);
    }
  }

  let status: React.ReactNode;
  if (loading) {
    status = (
      <>
        <span className="bma-spinner" aria-hidden="true" /> BRDR berekent tot {formatNumber(maxDistance, 1)} m in stappen van{" "}
        {formatNumber(distanceStep, 1)} m…
      </>
    );
  } else if (error) {
    status = <span className="bma-error">⚠ {error}</span>;
  } else if (hasResult) {
    status = (
      <>
        {steps.length} afstanden berekend
        {lastDurationMs !== null && <> in {formatNumber(lastDurationMs / 1000, 1)} s</>} ·{" "}
        {predictions.length} {predictions.length === 1 ? "voorspelling" : "voorspellingen"}
      </>
    );
  }

  function handleApply() {
    if (!currentStep) return;
    const aligned = structuredClone(currentStep.result);
    applyCurrentStepToInputGeometry();
    onApplyAlignedGeometry?.(aligned);
  }

  return (
    <div className="bma-layout">
      <div className="bma-map">
        <MapView
          crs={crs}
          step={currentStep}
          showReferenceLayer={showGrbOverlay}
          selectedGrbTypes={showGrbOverlay && requestParams?.grb_type ? [requestParams.grb_type] : undefined}
          baseLayerVisibility={baseLayerVisibility}
          showDiffLayers={!hasAppliedInputGeometry}
          suspendBrdrLayers={loading}
          loading={loading}
          inputGeometry={inputGeometry}
          onInputGeometryChange={updateInputGeometry}
          drawEnabled={false}
          allowGeometryEditing={false}
          layerVisibility={{ reference: showReference }}
        />
      </div>

      <aside className={`bma-panel${collapsed ? " is-collapsed" : ""}`} aria-label="BRDR-alignering">
        <header className="bma-head">
          <div>
            <h3>BRDR-alignering</h3>
            {collapsed && hasResult && (
              <p className="bma-sub">
                {formatNumber(Number(stepKey), 1)} m · {predictions.length}{" "}
                {predictions.length === 1 ? "voorspelling" : "voorspellingen"}
              </p>
            )}
            {!collapsed && (
              <p className="bma-sub">
                {variant === "chart"
                  ? "Kies een afstand in de grafiek of een voorspelling (★)."
                  : "Kies een voorspelling (★) en bekijk ze op de kaart."}
              </p>
            )}
          </div>
          <button
            type="button"
            className="bma-icon-button"
            onClick={() => setCollapsed(!collapsed)}
            aria-expanded={!collapsed}
            title={collapsed ? "Paneel openen" : "Paneel inklappen"}
          >
            {collapsed ? "▾" : "▴"}
          </button>
        </header>

        <div className="bma-body">
          <label className="bma-field">
            <span>Referentielaag</span>
            {isWfsReference ? (
              <span className="bma-static">PDOK BRK-percelen (WFS)</span>
            ) : (
              <select
                value={requestParams?.grb_type ?? "GRB - ADP - administratief perceel"}
                onChange={(event) => updateRequestParam("grb_type", event.target.value)}
              >
                {GRB_REFERENCE_LAYER_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option.replace(/^GRB - /, "")}
                  </option>
                ))}
              </select>
            )}
          </label>

          <div className="bma-grid2">
            <label className="bma-field">
              <span>Max. relevante afstand</span>
              <span className="bma-unit-input">
                <input
                  type="number"
                  min={0.5}
                  max={25}
                  step={0.5}
                  value={maxDistance}
                  onChange={(event) => updateRequestParam("max_relevant_distance", Number(event.target.value))}
                />
                m
              </span>
            </label>
            <label className="bma-field">
              <span>Stap</span>
              <span className="bma-unit-input">
                <input
                  type="number"
                  min={0.1}
                  max={5}
                  step={0.1}
                  value={distanceStep}
                  onChange={(event) => updateRequestParam("relevant_distance_step", Number(event.target.value))}
                />
                m
              </span>
            </label>
          </div>

          <details className="bma-advanced">
            <summary>Geavanceerd</summary>
            <label className="bma-field">
              <span>Processor</span>
              <select
                value={requestParams?.processor ?? "AlignerGeometryProcessor"}
                onChange={(event) => updateRequestParam("processor", event.target.value)}
              >
                {PROCESSOR_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="bma-field">
              <span>Open domein</span>
              <select
                value={requestParams?.od_strategy ?? "SNAP_ALL_SIDE"}
                onChange={(event) => updateRequestParam("od_strategy", event.target.value)}
              >
                {OPEN_DOMAIN_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="bma-field">
              <span>Snap-strategie</span>
              <select
                value={requestParams?.snap_strategy ?? "PREFER_VERTICES"}
                onChange={(event) => updateRequestParam("snap_strategy", event.target.value)}
              >
                {SNAP_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="bma-field">
              <span>Volledige referentie</span>
              <select
                value={requestParams?.full_reference_strategy ?? "prefer_full_reference"}
                onChange={(event) => updateRequestParam("full_reference_strategy", event.target.value)}
              >
                {FULL_REFERENCE_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
          </details>

          <label className="bma-check">
            <input type="checkbox" checked={showReference} onChange={() => setShowReference(!showReference)} />
            Referentie tonen op de kaart
          </label>

          <p className="bma-status" role="status">{status}</p>

          {hasResult && (
            <div className="bma-result">
              {variant === "chart" && (
                <>
                  <DistanceChart
                    steps={steps}
                    values={values}
                    predictionByStep={predictionByStep}
                    selectedIndex={stepIndex}
                    onSelect={setStepIndex}
                  />
                  <input
                    className="bma-slider"
                    type="range"
                    min={0}
                    max={steps.length - 1}
                    step={1}
                    value={stepIndex}
                    onChange={(event) => setStepIndex(Number(event.target.value))}
                    aria-label="Relevante afstand"
                    aria-valuetext={`${formatNumber(Number(stepKey), 1)} m`}
                  />
                </>
              )}

              <div className="bma-chips">
                {predictions.length > 0 ? (
                  <>
                    <span className="bma-muted">Voorspellingen</span>
                    {predictions.map(({ step, index }) => (
                      <button
                        key={step}
                        type="button"
                        className={`bma-chip${index === stepIndex ? " is-active" : ""}`}
                        onClick={() => setStepIndex(index)}
                        aria-pressed={index === stepIndex}
                      >
                        ★ {formatNumber(Number(step), 1)} m
                        <small>{formatScore(predictionScoreByStep[step])}</small>
                      </button>
                    ))}
                  </>
                ) : (
                  <span className="bma-muted">
                    Geen voorspelling gevonden. {variant === "chart" ? "Kies zelf een afstand met de schuifregelaar." : "Vergroot de maximale afstand."}
                  </span>
                )}
              </div>

              <table className="bma-detail">
                <tbody>
                  {detailRows.map(([label, value]) => (
                    <tr key={label}>
                      <td>{label}</td>
                      <td>{value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="bma-legend">
                <span><i className="is-result" />resultaat</span>
                <span><i className="is-plus" />erbij</span>
                <span><i className="is-min" />eraf</span>
                <span><i className="is-input" />origineel</span>
                <span><i className="is-reference" />referentie</span>
              </div>
            </div>
          )}

          <div className="bma-actions">
            <button type="button" className="bma-button is-primary" onClick={handleApply} disabled={!hasResult || loading}>
              ✓ Resultaat overnemen
            </button>
            {hasAppliedInputGeometry ? (
              <button type="button" className="bma-button" onClick={resetAppliedInputGeometry} disabled={loading}>
                ↺ Ongedaan maken
              </button>
            ) : (
              <button
                type="button"
                className="bma-button"
                onClick={() => void calculateForCurrentGeometry()}
                disabled={!inputGeometry || loading}
              >
                ↻ Herbereken
              </button>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
