import "./versionBadge";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./projections";
import GeoLifecycleManagerApp from "./geolifecycle/GeoLifecycleManagerApp";
import type { Geometry } from "./types/brdr";
// Shared look; keep this the last import so it overrides page styles.
import "./theme.css";

const DEFAULT_LINE: Geometry = {
  type: "LineString",
  coordinates: [
    [173103.5, 172312.2],
    [173113.8, 172316.2],
    [173123.6, 172320.0],
  ],
};

function LineLifecyclePage() {
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, []);

  return (
    <GeoLifecycleManagerApp
      demoName="GeoLifecycleManager — lijn"
      demoEyebrow="GeoLifecycleManager"
      compactSubtitle="Lijn doorheen de tijd"
      demoIntro="Volg hoe BRDR een lijn door opeenvolgende AdpF-versies beheert. Vergelijk per versie de lijn met de perceelsreferentie en bekijk welke CAPAKEYs geraakt worden."
      initialGeometry={DEFAULT_LINE}
      initialGeometryLabel="Standaardlijn"
      geometryType="LineString"
      showPresetControls={false}
      showReferenceLayer
      showGrbBackground
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LineLifecyclePage />
  </StrictMode>
);
