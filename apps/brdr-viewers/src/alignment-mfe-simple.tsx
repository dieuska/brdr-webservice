import "./versionBadge";
import { mountAlignmentMfe } from "./alignmentMfeApp";
import { GRB_MFE_EXAMPLE } from "./mfeExamples";
import "./index.css";
import "./App.css";
import "ol/ol.css";
import "./projections";
// Shared look; keep this the last import so it overrides page styles.
import "./theme.css";

mountAlignmentMfe(
  {
    max_relevant_distance: 10.0,
    relevant_distance_step: 0.2,
  },
  "Snelle alignering",
  "Compacte lijst met voorspellingen, zonder grafiek",
  "compact",
  GRB_MFE_EXAMPLE
);
