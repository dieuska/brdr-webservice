import type { BrdrSupportedCrs } from "./components/alignment/contracts";
import type { Geometry } from "./types/brdr";

// Example geometries for opening an alignment MFE directly (without a host viewer).
export interface MfeExample {
  crs: BrdrSupportedCrs;
  geometry: Geometry;
}

export const GRB_MFE_EXAMPLE: MfeExample = {
  crs: "EPSG:3812",
  geometry: {
    type: "Polygon",
    coordinates: [[
      [674109.9060417357, 679157.1345025133],
      [674108.4632313423, 679157.3194291368],
      [674067.2685345449, 679162.5997789158],
      [674067.2641152102, 679162.762377074],
      [674072.146275945, 679192.1411212096],
      [674118.837324664, 679183.5345530929],
      [674114.534713809, 679160.413227425],
      [674109.9508475964, 679157.1662145937],
      [674109.9060417357, 679157.1345025133],
    ]],
  },
};

export const BRK_MFE_EXAMPLE: MfeExample = {
  crs: "EPSG:28992",
  geometry: {
    type: "Polygon",
    coordinates: [[
      [115958.043, 401990.136],
      [115944.196, 401967.996],
      [115950.221, 401965.017],
      [115954.617, 401962.583],
      [115956.234, 401962.629],
      [115970.014, 401984.533],
      [115958.043, 401990.136],
    ]],
  },
};
