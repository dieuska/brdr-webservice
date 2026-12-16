import "./versionBadge";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Extent } from "ol/extent";
import GeoJSON from "ol/format/GeoJSON";
import type { BrdrRequestBody, BrdrResponse, BrdrStep, Geometry } from "./types/brdr";
import { fetchBrdrBulkResponse, getDefaultRequestBody } from "./api/brdrApi";
import MapView, { type MapGeometryItem } from "./components/map/MapView";
import { BRDR_CRS_31370, BRDR_CRS_3812, type BrdrSupportedCrs } from "./components/alignment/contracts";
import "./projections";
import "./base.css";
import { evaluationLabel, formatScore } from "./utils/evaluationLabel";
import "../bulk-dossiers.css";
import "ol/ol.css";
// Shared look; keep this the last import so it overrides page styles.
import "./theme.css";

type DossierStatus = "pending" | "processing" | "unchanged" | "auto_aligned" | "review" | "not_processed" | "corrected" | "error";

interface DossierFeature {
  type: "Feature";
  id?: string | number;
  /** Frontend-only key; never used as the visible business identifier. */
  brdrId?: string;
  /** Frontend-only normalized CRS for this loaded collection. */
  mapCrs?: BrdrSupportedCrs;
  properties?: {
    dossiernummer?: string;
    dossierstatus?: string;
    [key: string]: unknown;
  };
  geometry: Geometry;
}

interface DossierCollection {
  type: "FeatureCollection";
  features: DossierFeature[];
  crs?: unknown;
}

interface DossierResult {
  status: DossierStatus;
  response?: BrdrResponse;
  metadata?: Record<string, unknown>;
  stepKey?: string;
  step?: BrdrStep;
  diff?: number;
  score?: number;
  candidates?: DossierCandidate[];
  error?: string;
}

interface DossierCandidate {
  stepKey: string;
  step: BrdrStep;
  score?: number;
  diff?: number;
  evaluation?: string | null;
}

type ResultMap = Record<string, DossierResult>;

// Small batches, two at a time: the progress counter moves every few seconds
// instead of waiting a minute or more for the first batch of 100.
const BULK_BATCH_SIZE = 25;
const MAX_PARALLEL_BATCHES = 2;
const BULK_GRB_TYPES = ["GRB - ADP - administratief perceel"];

function businessId(feature: DossierFeature, index: number) {
  return String(feature.properties?.dossiernummer ?? feature.id ?? `dossier-${index + 1}`);
}

function dossierId(feature: DossierFeature, index: number) {
  return feature.brdrId ?? `brdr-feature-${index + 1}`;
}

function createInternalId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }

  // randomUUID is unavailable on non-secure HTTP origins. This fallback is
  // only used for the frontend's internal key and is never shown as a business ID.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function addInternalIds(features: DossierFeature[], crs: BrdrSupportedCrs) {
  return features.map((feature, index) => ({
    ...feature,
    brdrId: `brdr-feature-${index + 1}-${createInternalId()}`,
    mapCrs: crs,
  }));
}

function statusLabel(status?: DossierStatus) {
  return status === "unchanged" ? "Onveranderd"
    : status === "auto_aligned" ? "Automatisch gealigneerd"
      : status === "review" ? "Nakijken"
        : status === "not_processed" ? "Niet verwerkt"
          : status === "corrected" ? "Gecorrigeerd"
            : status === "processing" ? "Bezig…"
              : status === "error" ? "Fout"
                : "Niet geanalyseerd";
}

function makeRequest(features: DossierFeature[], startIndex = 0, explicitIds?: string[], crs: BrdrSupportedCrs = BRDR_CRS_31370): BrdrRequestBody {
  const request = structuredClone(getDefaultRequestBody());
  request.featurecollection.features = features.map((feature, index) => ({
    type: "Feature",
    id: explicitIds?.[index] ?? dossierId(feature, startIndex + index),
    properties: feature.properties ?? {},
    geometry: feature.geometry,
  }));
  request.params.crs = crs;
  request.params.reference_loader = "grb";
  request.params.grb_type = "GRB - ADP - administratief perceel";
  request.params.full_reference_strategy = "prefer_full_reference";
  request.params.od_strategy = "SNAP_ALL_SIDE";
  request.params.snap_strategy = "PREFER_VERTICES";
  request.params.max_relevant_distance = 3;
  request.params.relevant_distance_step = 0.2;
  request.params.processor = "AlignerGeometryProcessor";
  return request;
}

function getSelectedStep(response: BrdrResponse) {
  const keys = Object.keys(response.series).sort((a, b) => Number(a) - Number(b));
  // Preselect the most reliable prediction; on a tie, the smallest distance.
  const predictedKey = keys
    .filter((key) => response.predictions?.[key] === true)
    .reduce<string | undefined>((best, key) => {
      if (best === undefined) return key;
      return (response.prediction_scores?.[key] ?? 0) > (response.prediction_scores?.[best] ?? 0) ? key : best;
    }, undefined);
  const stepKey = predictedKey ?? keys[keys.length - 1];
  return stepKey ? { stepKey, step: response.series[stepKey] } : null;
}

function getDossierResult(response: BrdrResponse): DossierResult {
  const selected = getSelectedStep(response);
  if (!selected) return { status: "error", error: "Geen resultaat van BRDR ontvangen." };
  // The number and distance of predictions determine the business status:
  // one at 0 m is unchanged, one above 0 m is automatically aligned, and
  // multiple predictions require a manual review.
  const currentDiff = response.diffs?.["0.0"] ?? response.diffs?.[Object.keys(response.diffs)[0] ?? ""] ?? 0;
  const score = response.prediction_scores?.[selected.stepKey];
  const candidateKeys = Object.keys(response.series)
    .sort((a, b) => Number(a) - Number(b))
    .filter((key) => response.predictions?.[key] === true);
  const candidates = candidateKeys.map((stepKey) => ({
    stepKey,
    step: response.series[stepKey],
    score: response.prediction_scores?.[stepKey],
    diff: response.diffs?.[stepKey],
    evaluation: response.evaluations?.[stepKey],
  }));
  let status: DossierStatus;
  if (candidateKeys.length === 0) {
    status = "not_processed";
  } else if (candidateKeys.length > 1) {
    status = "review";
  } else if (Number(candidateKeys[0]) === 0 || candidateKeys[0] === "0.0") {
    status = "unchanged";
  } else {
    status = "auto_aligned";
  }
  return {
    status,
    response,
    stepKey: selected.stepKey,
    step: selected.step,
    diff: currentDiff,
    score,
    candidates,
  };
}

function formatDuration(milliseconds: number) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, "0");
  const seconds = (totalSeconds % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds}`;
}

type GeoJsonInputCrs = BrdrSupportedCrs | "EPSG:4326";

function normalizeCrs(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.toUpperCase().replace(/\s+/g, "");
  if (normalized.includes("CRS84") || normalized.includes("4326")) return "EPSG:4326";
  const code = normalized.match(/(?:EPSG[:/]|::)(\d{4})$/)?.[1] ?? normalized.match(/^(\d{4})$/)?.[1];
  return code ? `EPSG:${code}` : null;
}

function firstCoordinate(value: unknown): [number, number] | null {
  if (!Array.isArray(value)) return null;
  if (typeof value[0] === "number" && typeof value[1] === "number") {
    return [value[0], value[1]];
  }
  for (const child of value) {
    const coordinate = firstCoordinate(child);
    if (coordinate) return coordinate;
  }
  return null;
}

function detectGeoJsonCrs(collection: DossierCollection): GeoJsonInputCrs {
  const declared = collection.crs as { properties?: { name?: unknown; href?: unknown } } | string | undefined;
  const declaredValue = typeof declared === "string"
    ? declared
    : declared?.properties?.name ?? declared?.properties?.href;
  const normalized = normalizeCrs(declaredValue);
  if (normalized === "EPSG:4326" || normalized === BRDR_CRS_31370 || normalized === BRDR_CRS_3812) {
    return normalized;
  }

  const coordinate = collection.features.map((feature) => firstCoordinate(feature.geometry.coordinates)).find(Boolean);
  if (coordinate && Math.abs(coordinate[0]) <= 180 && Math.abs(coordinate[1]) <= 90) {
    return "EPSG:4326";
  }
  // Belgian Lambert 2008 eastings are around 500,000–700,000; Lambert 72
  // eastings are generally below 300,000. This is only a fallback when no
  // CRS metadata was provided by the GeoJSON.
  if (coordinate && coordinate[0] >= 400000) return BRDR_CRS_3812;
  return BRDR_CRS_31370;
}

function transformFeatureCollection(collection: DossierCollection) {
  const sourceCrs = detectGeoJsonCrs(collection);
  const targetCrs: BrdrSupportedCrs = sourceCrs === "EPSG:4326" ? BRDR_CRS_31370 : sourceCrs;
  const format = new GeoJSON();
  const features = collection.features.map((feature) => {
    const geometry = sourceCrs === targetCrs
      ? feature.geometry
      : format.writeGeometryObject(
        format.readGeometry(feature.geometry, { dataProjection: sourceCrs, featureProjection: targetCrs }),
        { dataProjection: targetCrs, featureProjection: targetCrs }
      ) as Geometry;
    return { ...feature, geometry };
  });
  return { sourceCrs, targetCrs, features };
}

function geometryIntersectsExtent(feature: DossierFeature, extent: Extent, crs: BrdrSupportedCrs) {
  const format = new GeoJSON();
  const geometry = format.readGeometry(
    feature.geometry,
    { dataProjection: crs, featureProjection: crs }
  );
  return geometry.intersectsExtent(extent);
}

function BulkMap({
  dossiers,
  results,
  selectedId,
  selectedGeometry,
  selectedResult,
  onSelect,
  onSelectCandidate,
  onAcceptCorrection,
  onOpenAlignment,
  fitRequestToken,
  fitContextRequestToken,
  bboxMode,
  onBboxSelected,
  clearBboxToken,
}: {
  dossiers: DossierFeature[];
  results: ResultMap;
  selectedId: string | null;
  selectedGeometry: Geometry | null;
  selectedResult: DossierResult | null;
  onSelect: (id: string) => void;
  onSelectCandidate: (stepKey: string) => void;
  onAcceptCorrection: () => void;
  onOpenAlignment: () => void;
  fitRequestToken: number;
  fitContextRequestToken: number;
  bboxMode: boolean;
  onBboxSelected: (extent: Extent) => void;
  clearBboxToken: number;
}) {
  const crs = dossiers[0]?.mapCrs ?? BRDR_CRS_31370;
  const selectedVisible = dossiers.some((feature, index) => dossierId(feature, index) === selectedId);
  const visibleResult = selectedVisible ? selectedResult : null;
  const visibleGeometry = selectedVisible ? selectedGeometry : null;
  const bulkLayerVisibility = useMemo(
    () => ({
      input: true,
      context: true,
      reference: true,
      brdrResult: Boolean(selectedResult?.response),
      brdrDiffMin: Boolean(selectedResult?.response),
      brdrDiffPlus: Boolean(selectedResult?.response),
    }),
    [selectedResult?.response]
  );
  const contextGeometries = useMemo<MapGeometryItem[]>(
    () => dossiers.map((feature, index) => {
      const id = dossierId(feature, index);
      const result = results[id];
      return {
        id,
        geometry: feature.geometry,
        label: id === selectedId ? businessId(feature, index) : "",
        status: result?.status,
      };
    }),
    [dossiers, results, selectedId]
  );
  const [map, setMap] = useState<import("ol/Map").default | null>(null);
  const [bboxDraft, setBboxDraft] = useState<{ start: [number, number]; current: [number, number] } | null>(null);
  const [bboxBox, setBboxBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);

  useEffect(() => {
    setBboxDraft(null);
    setBboxBox(null);
  }, [clearBboxToken]);

  useEffect(() => {
    if (!bboxMode) setBboxDraft(null);
  }, [bboxMode]);

  const handleMapReady = useCallback((nextMap: import("ol/Map").default) => setMap(nextMap), []);

  function mapPixelFromPointer(event: React.PointerEvent<HTMLDivElement>): [number, number] {
    if (map) {
      // OpenLayers accounts for the viewport's actual screen offset and
      // device pixel ratio. Using a manually calculated offset can otherwise
      // produce an extent outside the dossier layer.
      return map.getEventPixel(event.nativeEvent) as [number, number];
    }
    const rect = event.currentTarget.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  function finishBbox(event: React.PointerEvent<HTMLDivElement>) {
    if (!map || !bboxDraft) return;
    const end = mapPixelFromPointer(event);
    const minPixel: [number, number] = [Math.min(bboxDraft.start[0], end[0]), Math.min(bboxDraft.start[1], end[1])];
    const maxPixel: [number, number] = [Math.max(bboxDraft.start[0], end[0]), Math.max(bboxDraft.start[1], end[1])];
    const box = { left: minPixel[0], top: minPixel[1], width: maxPixel[0] - minPixel[0], height: maxPixel[1] - minPixel[1] };
    if (maxPixel[0] - minPixel[0] < 4 || maxPixel[1] - minPixel[1] < 4) {
      setBboxDraft(null);
      return;
    }
    const first = map.getCoordinateFromPixel(minPixel);
    const second = map.getCoordinateFromPixel(maxPixel);
    setBboxBox(box);
    setBboxDraft(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    onBboxSelected([
      Math.min(first[0], second[0]),
      Math.min(first[1], second[1]),
      Math.max(first[0], second[0]),
      Math.max(first[1], second[1]),
    ]);
  }

  return (
    <div className="bulk-map-interaction-layer">
      <MapView
        crs={crs}
        crsLabel={`CRS: ${crs} · ${crs === BRDR_CRS_3812 ? "Lambert 2008" : "Lambert 72"}`}
        step={visibleResult?.step ?? null}
        showReferenceLayer
        selectedGrbTypes={BULK_GRB_TYPES}
      showDiffLayers={Boolean(visibleResult?.response)}
      suspendBrdrLayers={!visibleResult?.response}
        loading={false}
        inputGeometry={visibleGeometry}
        onInputGeometryChange={() => undefined}
        contextGeometries={contextGeometries}
        selectedGeometryId={selectedId}
        selectionEnabled={!bboxMode}
        onSelectGeometryById={onSelect}
        fitRequestToken={fitRequestToken}
        fitContextRequestToken={fitContextRequestToken}
        onMapReady={handleMapReady}
        allowGeometryEditing={false}
        drawEnabled={false}
        layerVisibility={bulkLayerVisibility}
      />
      {selectedResult?.status === "review" && selectedResult.candidates && selectedResult.candidates.length > 1 && <aside className="bulk-map-candidate-dock">
        <strong>Kies een voorstel</strong>
        <span>BRDR vond meerdere mogelijke resultaten. Klik er een aan om het op de kaart te zien.</span>
        <div className="bulk-map-candidate-list">{selectedResult.candidates.map((candidate) => <button key={candidate.stepKey} className={`bulk-map-candidate ${selectedResult.stepKey === candidate.stepKey ? "is-selected" : ""}`} onClick={() => onSelectCandidate(candidate.stepKey)}><span>{candidate.stepKey} m</span><small>{evaluationLabel(candidate.evaluation, "Voorspelling")}</small></button>)}</div>
        <button className="bulk-map-mfe" onClick={onOpenAlignment}>Verfijn met de grafiek</button>
        {selectedResult.step?.result && <button className="bulk-map-accept" onClick={onAcceptCorrection}>Correctie accepteren</button>}
      </aside>}
      {bboxMode && <div
        className="bulk-bbox-capture"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          const point = mapPixelFromPointer(event);
          setBboxDraft({ start: point, current: point });
        }}
        onPointerMove={(event) => {
          if (bboxDraft) setBboxDraft((draft) => draft ? { ...draft, current: mapPixelFromPointer(event) } : null);
        }}
        onPointerUpCapture={finishBbox}
        onPointerCancel={() => setBboxDraft(null)}
      >
        {bboxDraft && <div
          className="bulk-bbox-preview"
          style={{
            left: Math.min(bboxDraft.start[0], bboxDraft.current[0]),
            top: Math.min(bboxDraft.start[1], bboxDraft.current[1]),
            width: Math.abs(bboxDraft.current[0] - bboxDraft.start[0]),
            height: Math.abs(bboxDraft.current[1] - bboxDraft.start[1]),
          }}
        />}
      </div>}
      {!bboxMode && bboxBox && <div
        className="bulk-bbox-fixed"
        style={{ left: bboxBox.left, top: bboxBox.top, width: bboxBox.width, height: bboxBox.height }}
        aria-label="Vastgelegde bbox-selectie"
      />}
    </div>
  );
}

function DossierDetailPanel({
  open,
  selectedLabel,
  selectedFeature,
  selectedResult,
  onOpenAlignment,
  onReset,
  onAccept,
  onClose,
  onSelectCandidate,
  onAnalyze,
}: {
  open: boolean;
  selectedLabel: string | null;
  selectedFeature?: DossierFeature;
  selectedResult: DossierResult | null;
  onOpenAlignment: () => void;
  onReset: () => void;
  onAccept: () => void;
  onClose: () => void;
  onSelectCandidate: (stepKey: string) => void;
  onAnalyze: () => void;
}) {
  if (!open) return null;
  const metadata = selectedResult?.response?.metadata ?? selectedResult?.metadata;
  const status = selectedResult?.status;
  const statusText = status === "unchanged"
    ? "De originele geometrie is onveranderd."
    : status === "auto_aligned"
      ? "BRDR vond één stabiel resultaat en heeft het dossier automatisch uitgelijnd."
      : status === "review"
        ? "BRDR vond meerdere mogelijke resultaten. Kies er een en accepteer de correctie."
        : status === "not_processed"
          ? "BRDR vond binnen 3 m geen stabiel resultaat."
          : status === "corrected"
            ? "De geometrie is manueel gecorrigeerd."
            : status === "processing"
              ? "BRDR analyseert dit dossier nu."
              : status === "error"
                ? selectedResult?.error ?? "De analyse is mislukt."
                : "Dit dossier is nog niet geanalyseerd.";

  return <section className="bulk-detail-ux">
    <div className="bulk-detail-ux-header">
      <div><span className="bulk-eyebrow">Dossier</span><h2>{selectedLabel ?? "—"}</h2></div>
      <button className="bulk-secondary" onClick={onClose}>Sluiten</button>
    </div>
    <div className={`bulk-status-card is-${status ?? "pending"}`}><span>Analyse-status</span><strong>{statusLabel(status)}</strong><p>{statusText}</p>{selectedResult?.stepKey && status !== "not_processed" && <small>Gekozen relevante afstand: <b>{selectedResult.stepKey} m</b></small>}</div>
    <div className="bulk-detail-ux-actions">{!selectedResult && <button className="bulk-primary" onClick={onAnalyze}>Analyseer dit dossier</button>}<button className="bulk-secondary" onClick={onOpenAlignment}>Verfijn met grafiek</button>{selectedResult && <button className="bulk-secondary" onClick={onReset}>Herstel origineel</button>}{status === "review" && <button className="bulk-primary" onClick={onAccept}>Correctie accepteren</button>}</div>
    {selectedResult?.response && <div className="bulk-ux-diff"><strong>Verschil met het origineel</strong><span><i className="diff-swatch diff-min" />valt weg</span><span><i className="diff-swatch diff-plus" />komt erbij</span>{selectedResult.stepKey && selectedResult.response.diffs?.[selectedResult.stepKey] !== undefined && <em>{selectedResult.response.diffs[selectedResult.stepKey].toFixed(2)} m² bij {selectedResult.stepKey} m</em>}</div>}
    {selectedResult?.candidates && selectedResult.candidates.length > 0 && <div className="bulk-ux-candidates"><strong>Voorspellingen</strong><span>Kies een resultaat om het op de kaart te zien.</span>{selectedResult.candidates.map((candidate) => <button key={candidate.stepKey} className={selectedResult.stepKey === candidate.stepKey ? "is-selected" : ""} onClick={() => onSelectCandidate(candidate.stepKey)}><b>{candidate.stepKey} m</b><small>{evaluationLabel(candidate.evaluation, "Voorspelling")}</small>{candidate.score !== undefined && <em>{formatScore(candidate.score)}</em>}</button>)}</div>}
    {selectedFeature && <details className="bulk-detail-disclosure"><summary>Dossierattributen</summary><dl>{Object.entries(selectedFeature.properties ?? {}).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{typeof value === "object" ? JSON.stringify(value) : String(value ?? "—")}</dd></div>)}</dl></details>}
    {selectedResult?.response && <details className="bulk-detail-disclosure"><summary>Technische metadata (BRDR)</summary>{metadata ? <pre>{JSON.stringify(metadata, null, 2)}</pre> : <p className="bulk-detail-no-metadata">Het antwoord van BRDR bevat geen metadata voor dit resultaat.</p>}</details>}
  </section>;
}

function BulkDossiersApp() {
  const [dossiers, setDossiers] = useState<DossierFeature[]>([]);
  const [mapCrs, setMapCrs] = useState<BrdrSupportedCrs>(BRDR_CRS_31370);
  const [results, setResults] = useState<ResultMap>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [analysisTotal, setAnalysisTotal] = useState(0);
  const [elapsedMilliseconds, setElapsedMilliseconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "pending" | "unchanged" | "auto_aligned" | "review" | "not_processed" | "corrected">("all");
  const [bboxMode, setBboxMode] = useState(false);
  const [bboxExtent, setBboxExtent] = useState<Extent | null>(null);
  const [bboxSelection, setBboxSelection] = useState<string[]>([]);
  const [clearBboxToken, setClearBboxToken] = useState(0);
  const [fitRequestToken, setFitRequestToken] = useState(0);
  const [fitContextRequestToken, setFitContextRequestToken] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [mfeOpen, setMfeOpen] = useState(false);
  const [mfeReady, setMfeReady] = useState(false);
  const mfeFrameRef = useRef<HTMLIFrameElement | null>(null);

  const loadDossierCollection = useCallback((collection: DossierCollection, fileName?: string) => {
    if (collection.type !== "FeatureCollection" || !Array.isArray(collection.features)) {
      throw new Error("Het bestand moet een GeoJSON FeatureCollection bevatten.");
    }
    if (collection.features.some((feature) => feature?.type !== "Feature" || !feature.geometry)) {
      throw new Error("Elke GeoJSON-feature moet een geometrie bevatten.");
    }
    const transformed = transformFeatureCollection(collection);
    const featuresWithInternalIds = addInternalIds(transformed.features, transformed.targetCrs);
    setDossiers(featuresWithInternalIds);
    setMapCrs(transformed.targetCrs);
    setResults({});
    setSelectedId(featuresWithInternalIds[0] ? dossierId(featuresWithInternalIds[0], 0) : null);
    setAnalysisTotal(featuresWithInternalIds.length);
    setProgress(0);
    setElapsedMilliseconds(0);
    setBboxMode(false);
    setBboxExtent(null);
    setBboxSelection([]);
    setClearBboxToken((value) => value + 1);
    setFitRequestToken((value) => value + 1);
    setFilter("all");
    setDetailOpen(false);
    setUploadedFileName(fileName ?? null);
    setError(null);
  }, []);

  useEffect(() => {
    if (!running) return;
    const startedAt = performance.now();
    setElapsedMilliseconds(0);
    const timer = window.setInterval(() => {
      setElapsedMilliseconds(performance.now() - startedAt);
    }, 250);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}dossiers.geojson`)
      .then((response) => {
        if (!response.ok) throw new Error(`Dataset kon niet geladen worden (${response.status}).`);
        return response.json() as Promise<DossierCollection>;
      })
      .then((collection) => loadDossierCollection(collection, "dossiers.geojson"))
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Dataset kon niet geladen worden."))
      .finally(() => setLoadingData(false));
  }, [loadDossierCollection]);

  async function handleGeoJsonFile(file: File) {
    if (running) return;
    try {
      const parsed = JSON.parse(await file.text()) as DossierCollection;
      loadDossierCollection(parsed, file.name);
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : "GeoJSON-bestand kon niet geladen worden.");
    }
  }

  function handleGeoJsonDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files[0];
    if (file) void handleGeoJsonFile(file);
  }

  const selectedIndex = dossiers.findIndex((feature, index) => dossierId(feature, index) === selectedId);
  const selectedFeature = selectedIndex >= 0 ? dossiers[selectedIndex] : undefined;
  const selectedBusinessId = selectedFeature && selectedIndex >= 0 ? businessId(selectedFeature, selectedIndex) : null;
  const selectedResult = selectedId ? results[selectedId] ?? null : null;
  const alignmentMfeUrl = useMemo(() => {
    if (!mfeOpen) return "";
    const url = new URL(`${import.meta.env.BASE_URL}alignment-mfe-simple.html`, window.location.href);
    url.searchParams.set("hostOrigin", window.location.origin);
    return url.toString();
  }, [mfeOpen]);

  function postGeometryToMfe() {
    if (!mfeReady || !selectedFeature || !mfeFrameRef.current?.contentWindow) return;
    mfeFrameRef.current.contentWindow.postMessage(
      { type: "BRDR_ALIGNMENT_INIT", payload: { crs: mapCrs, geometry: selectedFeature.geometry } },
      window.location.origin
    );
  }

  useEffect(() => {
    if (!mfeOpen) return;
    function handleMfeMessage(event: MessageEvent<unknown>) {
      if (event.origin !== window.location.origin || event.source !== mfeFrameRef.current?.contentWindow) return;
      const message = event.data as { type?: string; payload?: { geometry?: Geometry } };
      if (message.type === "BRDR_ALIGNMENT_READY") {
        setMfeReady(true);
        return;
      }
      if (message.type === "BRDR_ALIGNMENT_APPLY" && message.payload?.geometry && selectedId) {
        const geometry = message.payload.geometry;
        setResults((current) => {
          const currentResult = current[selectedId];
          const originalGeometry = selectedFeature?.geometry;
          if (!currentResult && !originalGeometry) return current;
          const correctedStep = currentResult?.step ?? {
            result: geometry,
            result_diff_min: originalGeometry ?? geometry,
            result_diff_plus: originalGeometry ?? geometry,
          };
          return {
            ...current,
            [selectedId]: {
              ...(currentResult ?? {}),
              status: "corrected",
              metadata: {
                ...(currentResult?.metadata ?? {}),
                source: "BRDR (verfijnd met grafiek)",
                correction_type: "manual_alignment",
                corrected_at: new Date().toISOString(),
              },
              step: { ...correctedStep, result: geometry },
            },
          };
        });
        setMfeOpen(false);
        setMfeReady(false);
        setFitRequestToken((value) => value + 1);
      }
    }
    window.addEventListener("message", handleMfeMessage);
    return () => window.removeEventListener("message", handleMfeMessage);
  }, [mfeOpen, selectedId]);

  useEffect(() => {
    postGeometryToMfe();
  }, [mfeReady, selectedId, selectedFeature, mapCrs]);

  function openAlignmentMfe() {
    if (!selectedFeature) return;
    setMfeReady(false);
    setMfeOpen(true);
  }
  const filteredDossiers = dossiers.filter((feature, index) => {
    const status = results[dossierId(feature, index)]?.status;
    return filter === "all" || (filter === "pending" ? !status : status === filter);
  });

  function chooseFilter(nextFilter: typeof filter) {
    setFilter(nextFilter);
    setFitContextRequestToken((value) => value + 1);
  }

  useEffect(() => {
    const filterByClass: Record<string, typeof filter> = {
      "is-pending": "pending",
      "is-unchanged": "unchanged",
      "is-auto-aligned": "auto_aligned",
      "is-review": "review",
      "is-not-processed": "not_processed",
      "is-corrected": "corrected",
    };
    const handleOverviewClick = (event: Event) => {
      const target = event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>(".bulk-stats > div, .bulk-left-counts > span")
        : null;
      if (!target) return;
      const filterClass = Object.keys(filterByClass).find((className) => target.classList.contains(className));
      if (filterClass) chooseFilter(filterByClass[filterClass]);
    };
    const overview = document.querySelector(".bulk-page");
    overview?.addEventListener("click", handleOverviewClick);
    return () => overview?.removeEventListener("click", handleOverviewClick);
  }, [dossiers.length]);
  const analysisDossiers = bboxExtent
    ? dossiers.filter((feature, index) => bboxSelection.includes(dossierId(feature, index)))
    : dossiers;
  const analyzableDossiers = useMemo(
    () => analysisDossiers.filter((feature) => {
      const status = results[dossierId(feature, dossiers.indexOf(feature))]?.status;
      return !status || status === "error";
    }),
    [analysisDossiers, dossiers, results]
  );
  const counts = useMemo(() => {
    const values = Object.values(results);
    const analyzedIds = new Set(Object.keys(results));
    return {
      pending: dossiers.filter((feature, index) => !analyzedIds.has(dossierId(feature, index))).length,
      unchanged: values.filter((result) => result.status === "unchanged").length,
      autoAligned: values.filter((result) => result.status === "auto_aligned").length,
      review: values.filter((result) => result.status === "review").length,
      notProcessed: values.filter((result) => result.status === "not_processed").length,
      corrected: values.filter((result) => result.status === "corrected").length,
      error: values.filter((result) => result.status === "error").length,
      processed: values.filter((result) => ["unchanged", "auto_aligned", "review", "not_processed", "corrected", "error"].includes(result.status)).length,
    };
  }, [dossiers, results]);
  const selectedMetadata = selectedResult?.response?.metadata ?? selectedResult?.metadata;
  const dossierProperties = selectedFeature?.properties ?? {};

  const handleBboxSelected = useCallback((extent: Extent) => {
    const selectedIds = dossiers
      .map((feature, index) => ({ feature, id: dossierId(feature, index) }))
      .filter(({ feature }) => geometryIntersectsExtent(feature, extent, mapCrs))
      .map(({ id }) => id);
    setBboxSelection(selectedIds);
    setBboxExtent(extent);
    setBboxMode(false);
    setError(selectedIds.length ? null : "Geen dossiers gevonden binnen de geselecteerde bbox.");
  }, [dossiers]);

  function startBboxSelection() {
    setBboxMode(true);
    setError(null);
  }

  function cancelBboxSelection() {
    setBboxMode(false);
    setError(null);
  }

  async function runBulkAnalysis(targetDossiers: DossierFeature[] | unknown = analyzableDossiers, clearBbox = true) {
    const dossiersToAnalyze = (Array.isArray(targetDossiers) ? targetDossiers : analyzableDossiers).filter((feature): feature is DossierFeature => Boolean(feature && typeof feature === "object" && "geometry" in feature))
      .filter((feature) => {
      const status = results[dossierId(feature, dossiers.indexOf(feature))]?.status;
      return !status || status === "error";
      });
    if (!dossiersToAnalyze.length || running) return;
    if (clearBbox) setClearBboxToken((value) => value + 1);
    setRunning(true);
    setError(null);
    setProgress(0);
    setAnalysisTotal(dossiersToAnalyze.length);
    const batches: Array<{ features: DossierFeature[]; originalIndexes: number[] }> = [];
    for (let startIndex = 0; startIndex < dossiersToAnalyze.length; startIndex += BULK_BATCH_SIZE) {
      const features = dossiersToAnalyze.slice(startIndex, startIndex + BULK_BATCH_SIZE);
      batches.push({ features, originalIndexes: features.map((feature) => dossiers.indexOf(feature)) });
    }

    let nextBatchIndex = 0;
    let completedFeatures = 0;
    let failedBatches = 0;
    async function processBatch() {
      while (nextBatchIndex < batches.length) {
        const batchIndex = nextBatchIndex++;
        const batch = batches[batchIndex];
        if (!batch) return;
        const batchIds = batch.originalIndexes.map((index) => dossierId(dossiers[index], index));
        setResults((current) => ({
          ...current,
          ...Object.fromEntries(batchIds.map((id) => [id, { status: "processing" as DossierStatus }])),
        }));
        try {
          const response = await fetchBrdrBulkResponse(
            makeRequest(batch.features, 0, batchIds, mapCrs),
            { includeMetadata: true },
          );
          const batchResults: ResultMap = {};
          batch.features.forEach((_feature, index) => {
            const id = batchIds[index];
            const featureResponse = response.results[id];
            batchResults[id] = featureResponse
              ? getDossierResult(featureResponse)
              : { status: "error", error: response.errors[id] ?? "Geen resultaat ontvangen voor dit dossier." };
          });
          setResults((current) => ({ ...current, ...batchResults }));
        } catch (reason: unknown) {
          failedBatches += 1;
          const batchError = reason instanceof Error ? reason.message : "Bulkverwerking mislukt.";
          const batchResults: ResultMap = {};
          batch.features.forEach((feature, index) => {
            const originalIndex = batch.originalIndexes[index];
            batchResults[dossierId(feature, originalIndex)] = { status: "error", error: batchError };
          });
          setResults((current) => ({ ...current, ...batchResults }));
        } finally {
          completedFeatures += batch.features.length;
          setProgress(completedFeatures);
        }
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(MAX_PARALLEL_BATCHES, batches.length) }, () => processBatch())
    );
    if (failedBatches > 0) {
      setError(`${failedBatches} batch${failedBatches === 1 ? "" : "es"} kon niet volledig verwerkt worden.`);
    }
    setRunning(false);
  }

  function selectDossier(id: string) {
    setSelectedId(id);
    setDetailOpen(true);
    setFitRequestToken((value) => value + 1);
  }

  function analyzeSelectedDossier() {
    if (selectedFeature) void runBulkAnalysis([selectedFeature], false);
  }

  function resetSelectedDossier() {
    if (!selectedId) return;
    setResults((current) => {
      const next = { ...current };
      delete next[selectedId];
      return next;
    });
    setFitRequestToken((value) => value + 1);
  }

  function selectCandidate(stepKey: string) {
    if (!selectedId || !selectedResult?.response) return;
    const step = selectedResult.response.series[stepKey];
    if (!step) return;
    setResults((current) => ({
      ...current,
      [selectedId]: { ...current[selectedId], stepKey, step },
    }));
  }

  function acceptCorrection() {
    const correctedStep = selectedResult?.step;
    if (!selectedId || !correctedStep?.result) return;
    setResults((current) => ({
      ...current,
      [selectedId]: { ...current[selectedId], status: "corrected", step: correctedStep },
    }));
  }

  function exportResults() {
    const collection = {
      type: "FeatureCollection",
      features: dossiers.map((feature, index) => {
        const id = dossierId(feature, index);
        const result = results[id];
        const { brdrId: _brdrId, mapCrs: _mapCrs, ...sourceFeature } = feature;
        return { ...sourceFeature, geometry: result?.step?.result ?? feature.geometry, properties: { ...feature.properties, brdr_status: result?.status ?? "niet geanalyseerd", brdr_diff: result?.diff ?? null } };
      }),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(collection, null, 2)], { type: "application/geo+json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "dossiers-brdr-resultaat.geojson";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="bulk-page">
      <header className="bulk-header">
        <div><a href="./index.html" className="bulk-back">← Alle demo's</a><p className="bulk-eyebrow">Batchverwerking</p><h1>Honderden dossiers tegelijk controleren</h1><p className="bulk-intro">BRDR vergelijkt elke dossiergeometrie met het actuele GRB-perceel en zoekt tot 3 m ver naar een stabiele aansluiting. Wat al klopt, blijft <strong>onveranderd</strong>; met één duidelijk resultaat wordt het dossier <strong>automatisch uitgelijnd</strong>; bij twijfel komt het bij <strong>nakijken</strong> terecht.</p><p className="bulk-header-crs">Coördinatenstelsel: <strong>{mapCrs}</strong> · {mapCrs === BRDR_CRS_3812 ? "Lambert 2008" : "Lambert 72"}</p></div>
        <div className="bulk-header-actions"><button className="bulk-primary" onClick={runBulkAnalysis} disabled={running || loadingData || !analyzableDossiers.length}>{running ? `Bezig · ${progress} van ${analysisTotal}` : analyzableDossiers.length ? bboxExtent ? `Analyseer nieuwe dossiers (${analyzableDossiers.length})` : `Analyseer nieuwe dossiers (${analyzableDossiers.length})` : "Alles geanalyseerd"}</button><button className="bulk-secondary" onClick={bboxMode ? cancelBboxSelection : startBboxSelection} disabled={running || loadingData}>{bboxMode ? "Annuleer gebiedsselectie" : bboxExtent ? `Nieuw gebied (${analysisDossiers.length} dossiers)` : "Selecteer een gebied"}</button><button className="bulk-secondary" onClick={exportResults} disabled={!counts.processed}>Exporteer resultaat</button></div>
      </header>
      {error && <div className="bulk-alert">{error}</div>}
      <section
        className={`bulk-upload-zone ${dragActive ? "is-dragging" : ""}`}
        onDragEnter={(event) => { event.preventDefault(); if (!running) setDragActive(true); }}
        onDragOver={(event) => { event.preventDefault(); if (!running) setDragActive(true); }}
        onDragLeave={(event) => { event.preventDefault(); setDragActive(false); }}
        onDrop={handleGeoJsonDrop}
      >
        <div><strong>Eigen GeoJSON inladen</strong><span>Sleep een GeoJSON FeatureCollection hierheen om dezelfde bulkflow te gebruiken{uploadedFileName ? ` · actief: ${uploadedFileName}` : " · standaarddataset: dossiers.geojson"}.</span></div>
        <label className="bulk-upload-button">Kies GeoJSON<input type="file" accept=".geojson,.json,application/geo+json,application/json" disabled={running} onChange={(event) => { const file = event.target.files?.[0]; if (file) void handleGeoJsonFile(file); event.currentTarget.value = ""; }} /></label>
      </section>
      <section className="bulk-stats" aria-label="Batchstatus"><div><strong>{dossiers.length || "—"}</strong><span>Dossiers geladen</span></div><div className="is-pending"><strong>{counts.pending}</strong><span>Niet geanalyseerd</span></div><div className="is-unchanged"><strong>{counts.unchanged}</strong><span>Onveranderd</span></div><div className="is-auto-aligned"><strong>{counts.autoAligned}</strong><span>Automatisch gealigneerd</span></div><div className="is-review"><strong>{counts.review}</strong><span>Nakijken</span></div><div className="is-not-processed"><strong>{counts.notProcessed}</strong><span>Niet verwerkt</span></div><div className="bulk-progress-group"><div className="bulk-progress"><span style={{ width: analysisTotal ? `${(progress / analysisTotal) * 100}%` : "0%" }} /></div><span className="bulk-timer" aria-live="polite">{running ? `Verwerking ${formatDuration(elapsedMilliseconds)}` : progress > 0 ? `Totale tijd ${formatDuration(elapsedMilliseconds)}` : "Klaar om te starten"}</span></div></section>
      <main className="bulk-content">
        <section className="bulk-map-panel"><div className="bulk-panel-heading"><div><h2>Dossierkaart</h2><p>{bboxMode ? "Sleep met de muis een rechthoek over de kaart en laat los om de bbox vast te zetten." : bboxExtent ? `${bboxSelection.length} dossiers geselecteerd binnen bbox.` : "Klik op een dossier voor details. De referentiekaart toont het actuele GRB."}</p></div><div className="bulk-legend"><span><i className="legend-dot is-unchanged" />Onveranderd</span><span><i className="legend-dot is-auto-aligned" />Automatisch gealigneerd</span><span><i className="legend-dot is-review" />Nakijken</span><span><i className="legend-dot is-not-processed" />Niet verwerkt</span></div></div><div className="bulk-map"><BulkMap dossiers={filteredDossiers} results={results} selectedId={selectedId} selectedGeometry={selectedResult?.status === "corrected" && selectedResult.step?.result ? selectedResult.step.result : selectedFeature?.geometry ?? null} selectedResult={selectedResult} onSelect={selectDossier} onSelectCandidate={selectCandidate} onAcceptCorrection={acceptCorrection} onOpenAlignment={openAlignmentMfe} fitRequestToken={fitRequestToken} fitContextRequestToken={fitContextRequestToken} bboxMode={bboxMode} onBboxSelected={handleBboxSelected} clearBboxToken={clearBboxToken} />{loadingData && <div className="bulk-map-loading">Dossiers laden…</div>}</div></section>
        <aside className="bulk-list-panel"><div className="bulk-left-overview"><div className="bulk-left-overview-title"><strong>Bulkoverzicht</strong><span>{counts.processed} / {analysisTotal || dossiers.length} verwerkt</span></div><div className="bulk-left-progress"><span style={{ width: analysisTotal ? `${(progress / analysisTotal) * 100}%` : "0%" }} /></div><div className="bulk-left-counts"><span className="is-pending"><strong>{counts.pending}</strong>Niet geanalyseerd</span><span className="is-unchanged"><strong>{counts.unchanged}</strong>Onveranderd</span><span className="is-auto-aligned"><strong>{counts.autoAligned}</strong>Automatisch</span><span className="is-review"><strong>{counts.review}</strong>Nakijken</span><span className="is-not-processed"><strong>{counts.notProcessed}</strong>Niet verwerkt</span><span className="is-corrected"><strong>{counts.corrected}</strong>Gecorrigeerd</span></div><span className="bulk-left-timer">{running ? `Verwerking ${formatDuration(elapsedMilliseconds)}` : progress > 0 ? `Totale tijd ${formatDuration(elapsedMilliseconds)}` : "Klaar om te starten"}</span></div><div className="bulk-panel-heading bulk-list-heading"><div><h2>Dossiers</h2><p>{filteredDossiers.length} van {dossiers.length} zichtbaar</p></div><select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)} aria-label="Filter dossiers"><option value="all">Alle dossiers</option><option value="pending">Niet geanalyseerd</option><option value="unchanged">Onveranderd</option><option value="auto_aligned">Automatisch gealigneerd</option><option value="review">Nakijken</option><option value="not_processed">Niet verwerkt</option><option value="corrected">Gecorrigeerd</option></select></div><div className="bulk-list">{filteredDossiers.map((feature) => { const index = dossiers.indexOf(feature); const id = dossierId(feature, index); const result = results[id]; return <button key={id} className={`dossier-row ${selectedId === id ? "is-selected" : ""}`} onClick={() => selectDossier(id)}><span className={`dossier-status-dot ${result?.status ?? "pending"}`} /><span className="dossier-row-main"><strong>{businessId(feature, index)}</strong><small>{feature.properties?.dossierstatus ?? "Status onbekend"}</small></span><span className="dossier-row-result">{statusLabel(result?.status)}</span></button>; })}</div></aside>
      </main>
      <section className={`bulk-detail ${detailOpen ? "" : "is-collapsed"}`}><div className="bulk-detail-header"><div><p className="bulk-eyebrow">Geselecteerd dossier</p><h2>{selectedId ?? "Selecteer een dossier"}</h2>{selectedFeature && <p>{selectedFeature.properties?.dossierstatus ?? "Geen dossierstatus"}</p>}</div><div className="bulk-detail-actions">{selectedFeature && <button className="bulk-secondary" onClick={openAlignmentMfe}>Verfijn met grafiek</button>}{selectedResult && <button className="bulk-secondary" onClick={resetSelectedDossier}>Herstel origineel</button>}{selectedResult?.status === "review" && <button className="bulk-primary" onClick={acceptCorrection}>Correctie accepteren</button>}<button className="bulk-secondary" onClick={() => setDetailOpen(false)} aria-label="Sluit dossierdetail">Sluiten</button></div></div>{selectedFeature && <details className="bulk-detail-disclosure"><summary>Dossierattributen</summary><dl>{Object.entries(dossierProperties).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{typeof value === "object" ? JSON.stringify(value) : String(value ?? "—")}</dd></div>)}</dl></details>}{selectedMetadata && <details className="bulk-detail-disclosure"><summary>Technische metadata (BRDR)</summary><pre>{JSON.stringify(selectedMetadata, null, 2)}</pre></details>}{selectedResult?.response && <div className="bulk-detail-grid"><div><strong>{statusLabel(selectedResult.status)}</strong><p>Rood toont wat BRDR van het origineel weghaalt, groen wat erbij komt.</p><div className="bulk-diff-legend"><span><i className="diff-swatch diff-min" />valt weg</span><span><i className="diff-swatch diff-plus" />komt erbij</span></div></div><div className="bulk-detail-metric"><span>Verschilscore op 0 m</span><strong>{selectedResult.diff?.toFixed(2) ?? "—"}</strong><small>verschil bij relevante afstand 0 m</small></div></div>}{selectedResult?.candidates && selectedResult.candidates.length > 0 && <div className="bulk-candidates"><div><strong>Voorspellingen</strong><span>Kies een voorstel om de afwijking en correctie te bekijken.</span></div><div className="bulk-candidate-list">{selectedResult.candidates.map((candidate) => <button key={candidate.stepKey} className={`bulk-candidate ${selectedResult.stepKey === candidate.stepKey ? "is-selected" : ""}`} onClick={() => selectCandidate(candidate.stepKey)}><span><strong>{candidate.stepKey} m</strong><small>{evaluationLabel(candidate.evaluation, "Voorspelling")}</small></span><em>{candidate.score !== undefined ? formatScore(candidate.score) : "—"}</em></button>)}</div></div>}{selectedResult?.status === "unchanged" && <p className="bulk-success">Onveranderd: BRDR vond één stabiel resultaat op 0 m.</p>}{selectedResult?.status === "auto_aligned" && <p className="bulk-auto-aligned">Automatisch uitgelijnd: BRDR vond één stabiel resultaat op een grotere afstand.</p>}{selectedResult?.status === "review" && <p className="bulk-review">BRDR vond meerdere mogelijke resultaten. Dit dossier moet nagekeken worden.</p>}{selectedResult?.status === "not_processed" && <p className="bulk-not-processed">BRDR vond geen stabiel resultaat. Dit dossier is niet verwerkt.</p>}{selectedResult?.status === "corrected" && <p className="bulk-corrected">Correctie handmatig geaccepteerd. Dit dossier wordt als gecorrigeerd gemarkeerd en kan worden geëxporteerd.</p>}{selectedResult?.status === "error" && <p className="bulk-error">{selectedResult.error}</p>}{!selectedResult && <p className="bulk-empty">Start de batchanalyse om voor dit dossier een BRDR-resultaat te berekenen.</p>}</section>
      <DossierDetailPanel open={detailOpen} selectedLabel={selectedBusinessId} selectedFeature={selectedFeature} selectedResult={selectedResult} onOpenAlignment={openAlignmentMfe} onReset={resetSelectedDossier} onAccept={acceptCorrection} onClose={() => setDetailOpen(false)} onSelectCandidate={selectCandidate} onAnalyze={analyzeSelectedDossier} />
      {mfeOpen && <div className="bulk-mfe-modal" role="dialog" aria-modal="true" aria-label="Verfijnen met grafiek"><div className="bulk-mfe-dialog"><div className="bulk-mfe-dialog-header"><div><strong>Verfijnen met grafiek</strong><span>{selectedBusinessId ?? selectedId}</span></div><button className="bulk-secondary" onClick={() => { setMfeOpen(false); setMfeReady(false); }}>Sluiten</button></div><iframe ref={mfeFrameRef} title="Verfijnen met grafiek" src={alignmentMfeUrl} /></div></div>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><BulkDossiersApp /></StrictMode>);
