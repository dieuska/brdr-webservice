import type { Geometry } from "../../types/brdr";
import { BrdrMapAlignment } from "./BrdrMapAlignment";
import type { BrdrAlignmentParams, BrdrSupportedCrs } from "./contracts";

export interface BrdrCompactAlignmentViewerProps {
  crs: BrdrSupportedCrs;
  inputGeometry: Geometry;
  initialRequestParams?: Partial<BrdrAlignmentParams>;
  onApplyAlignedGeometry?: (geometry: Geometry) => void;
  onLoadingChange?: (loading: boolean) => void;
  onErrorChange?: (message: string | null) => void;
}

/** Quick alignment: only the predictions, without the chart. */
export function BrdrCompactAlignmentViewer(props: BrdrCompactAlignmentViewerProps) {
  return <BrdrMapAlignment variant="compact" {...props} />;
}
