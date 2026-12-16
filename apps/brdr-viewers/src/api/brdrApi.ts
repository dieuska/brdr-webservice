import requestBody from "../data/request_body.json";
import { API_BASE_URL, apiFetch } from "./apiBaseUrl";
import type {
  AdpfCollectionSummary,
  BrdrRequestBody,
  BrdrResponse,
  BrdrBulkResponse,
} from "../types/brdr";


export function getDefaultRequestBody(): BrdrRequestBody {
  return requestBody as BrdrRequestBody;
}

function getFeatureId(payload: BrdrRequestBody): string | null {
  const firstFeature = payload.featurecollection.features[0];
  if (!firstFeature?.id) {
    return null;
  }
  return String(firstFeature.id);
}

function formatErrorDetail(detail: unknown): string {
  if (typeof detail === "string") {
    return detail;
  }
  if (typeof detail === "number" || typeof detail === "boolean") {
    return String(detail);
  }
  if (Array.isArray(detail)) {
    return detail.map((item) => formatErrorDetail(item)).join(" | ");
  }
  if (detail && typeof detail === "object") {
    const record = detail as Record<string, unknown>;
    if (typeof record.msg === "string") {
      return record.msg;
    }
    if (typeof record.detail === "string") {
      return record.detail;
    }
    try {
      return JSON.stringify(record);
    } catch {
      return "Onbekende fout.";
    }
  }
  return "Onbekende fout.";
}

function cloneWithGrbType(
  payload: BrdrRequestBody,
  grbType: string
): BrdrRequestBody {
  const next = structuredClone(payload);
  if (next.params) {
    next.params.grb_type = grbType;
  }
  return next;
}

function forceGrbReference(payload: BrdrRequestBody): BrdrRequestBody {
  const next = structuredClone(payload);
  if (!next.params) {
    return next;
  }
  if (
    next.params.reference_loader &&
    next.params.reference_loader !== "grb"
  ) {
    return next;
  }
  next.params.reference_loader = "grb";
  delete next.params.reference_url;
  delete next.params.reference_id_property;
  delete next.params.reference_typename;
  delete next.params.reference_collection;
  delete next.params.reference_partition;
  delete next.params.reference_limit;
  return next;
}

interface FetchBrdrOptions {
  includeMetadata?: boolean;
}

async function postViewerRequest(
  payload: BrdrRequestBody,
  options: FetchBrdrOptions = {}
): Promise<Response> {
  const sanitizedPayload = forceGrbReference(payload);
  const featureId = getFeatureId(sanitizedPayload);
  const params = new URLSearchParams();
  if (featureId) {
    params.set("feature_id", featureId);
  }
  if (options.includeMetadata) {
    params.set("include_metadata", "true");
  }
  const query = params.toString() ? `?${params.toString()}` : "";
  const url = `${API_BASE_URL}/aligner${query}`;

  return apiFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(sanitizedPayload),
  });
}

export async function fetchBrdrResponse(
  payload: BrdrRequestBody,
  options: FetchBrdrOptions = {}
): Promise<BrdrResponse> {
  let response = await postViewerRequest(payload, options);

  // Compatibiliteit: sommige backend-versies verwachten legacy GRB labels,
  // andere de nieuwe labels. Bij 422 proberen we automatisch de andere variant.
  if (response.status === 422) {
    let detailText = "";
    try {
      const errorBody = await response.clone().json();
      detailText = formatErrorDetail(errorBody?.detail ?? errorBody);
    } catch {
      detailText = "";
    }

    const expectsLegacy = detailText.includes("GRB - ADP - administratief perceel");
    const expectsNew = detailText.includes("Administratieve percelen");

    if (expectsLegacy && payload.params.grb_type === "Administratieve percelen") {
      response = await postViewerRequest(
        cloneWithGrbType(payload, "GRB - ADP - administratief perceel"),
        options
      );
    } else if (
      expectsNew &&
      payload.params.grb_type === "GRB - ADP - administratief perceel"
    ) {
      response = await postViewerRequest(
        cloneWithGrbType(payload, "Administratieve percelen"),
        options
      );
    }
  }

  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`;
    try {
      const errorBody = await response.json();
      if (errorBody?.detail !== undefined) {
        detail = formatErrorDetail(errorBody.detail);
      } else {
        detail = formatErrorDetail(errorBody);
      }
    } catch {
      // Keep default message when response body is not JSON.
    }
    throw new Error(`BRDR gaf een fout: ${detail}`);
  }

  const responseData = (await response.json()) as BrdrResponse;
  return responseData;
}

export async function fetchBrdrBulkResponse(
  payload: BrdrRequestBody,
  options: FetchBrdrOptions = {}
): Promise<BrdrBulkResponse> {
  const sanitizedPayload = forceGrbReference(payload);
  const params = new URLSearchParams();
  if (options.includeMetadata) {
    params.set("include_metadata", "true");
  }
  const query = params.toString() ? `?${params.toString()}` : "";
  const response = await apiFetch(`${API_BASE_URL}/aligner/bulk${query}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(sanitizedPayload),
  });

  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`;
    try {
      const errorBody = await response.json();
      detail = errorBody?.detail ? formatErrorDetail(errorBody.detail) : formatErrorDetail(errorBody);
    } catch {
      // Keep default message when response body is not JSON.
    }
    throw new Error(`BRDR gaf een fout bij de batch: ${detail}`);
  }

  return (await response.json()) as BrdrBulkResponse;
}

export async function fetchAdpfCollections(): Promise<AdpfCollectionSummary[]> {
  const response = await apiFetch(`${API_BASE_URL}/adpf/collections`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`Failed to load Adpf collections: ${response.status} ${response.statusText}`);
  }
  const payload = (await response.json()) as { collections?: AdpfCollectionSummary[] };
  return Array.isArray(payload.collections) ? payload.collections : [];
}

