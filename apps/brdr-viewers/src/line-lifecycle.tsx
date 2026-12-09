import "./versionBadge";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./projections";
import GeoLifecycleManagerApp from "./geolifecycle/GeoLifecycleManagerApp";
import type { Geometry } from "./types/brdr";

const DEFAULT_LINE: Geometry = {
  type: "LineString",
  coordinates: [
    [173108.6, 172313.7],
    [173113.8, 172316.2],
    [173118.6, 172318.0],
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
      compactSubtitle="Lijnlevensloop"
      demoIntro="Start met één lijn en volg hoe BRDR die geometrie doorheen opeenvolgende AdpF-versies beheert."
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
