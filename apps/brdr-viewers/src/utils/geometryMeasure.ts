import type { Geometry } from "../types/brdr";

// Planar measurements for the metric CRSs the demos use (EPSG:3812, 31370, 28992).
// Results from the API can be GeometryCollections, so the input is typed loosely.

type AnyGeometry = Geometry | { type: "GeometryCollection"; geometries: AnyGeometry[] } | null | undefined;

function ringArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function polygonArea(rings: number[][][]): number {
  if (rings.length === 0) return 0;
  return rings.slice(1).reduce((area, hole) => area - ringArea(hole), ringArea(rings[0]));
}

function lineLength(coords: number[][]): number {
  let length = 0;
  for (let i = 1; i < coords.length; i++) {
    length += Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
  }
  return length;
}

export function geometryArea(geometry: AnyGeometry): number {
  if (!geometry) return 0;
  switch (geometry.type) {
    case "Polygon":
      return polygonArea(geometry.coordinates);
    case "MultiPolygon":
      return geometry.coordinates.reduce((sum, rings) => sum + polygonArea(rings), 0);
    case "GeometryCollection":
      return geometry.geometries.reduce((sum, part) => sum + geometryArea(part), 0);
    default:
      return 0;
  }
}

export function geometryLength(geometry: AnyGeometry): number {
  if (!geometry) return 0;
  switch (geometry.type) {
    case "LineString":
      return lineLength(geometry.coordinates);
    case "MultiLineString":
      return geometry.coordinates.reduce((sum, line) => sum + lineLength(line), 0);
    case "GeometryCollection":
      return geometry.geometries.reduce((sum, part) => sum + geometryLength(part), 0);
    default:
      return 0;
  }
}

export function geometryKind(geometry: AnyGeometry): "polygon" | "line" | "point" | null {
  if (!geometry) return null;
  if (geometry.type === "GeometryCollection") {
    return geometry.geometries.map(geometryKind).find(Boolean) ?? null;
  }
  if (geometry.type.endsWith("Polygon")) return "polygon";
  if (geometry.type.endsWith("LineString")) return "line";
  return "point";
}

/** Dutch number formatting with a fixed number of decimals. */
export function formatNumber(value: number | null | undefined, decimals = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "–";
  return value.toLocaleString("nl-BE", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
