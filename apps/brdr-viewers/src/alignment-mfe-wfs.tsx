import "./versionBadge";
import { mountAlignmentMfe } from "./alignmentMfeApp";
import { BRK_MFE_EXAMPLE } from "./mfeExamples";
import "./index.css";
import "./App.css";
import "ol/ol.css";
import "./projections";
// Shared look; keep this the last import so it overrides page styles.
import "./theme.css";

mountAlignmentMfe({
  reference_loader: "wfs",
  reference_url: "https://service.pdok.nl/kadaster/kadastralekaart/wfs/v5_0",
  reference_id_property: "identificatieLokaalID",
  reference_typename: "kadastralekaart:Perceel",
  max_relevant_distance: 10.0,
  relevant_distance_step: 0.2,
}, "BRK/WFS alignering (Nederland)", "Referentie via PDOK BRK percelen (WFS)", "full", BRK_MFE_EXAMPLE);
