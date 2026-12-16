import type { Geometry } from "../../types/brdr";
import { BrdrMapAlignment } from "./BrdrMapAlignment";
import type { BrdrAlignmentParams, BrdrSupportedCrs } from "./contracts";

export interface BrdrAlignmentViewerProps {
  crs: BrdrSupportedCrs;
  inputGeometry: Geometry;
  initialRequestParams?: Partial<BrdrAlignmentParams>;
  onApplyAlignedGeometry?: (geometry: Geometry) => void;
  onLoadingChange?: (loading: boolean) => void;
  onErrorChange?: (message: string | null) => void;
}

/** Alignment with a chart of the difference per relevant distance. */
export function BrdrAlignmentViewer(props: BrdrAlignmentViewerProps) {
  return <BrdrMapAlignment variant="chart" {...props} />;
}
