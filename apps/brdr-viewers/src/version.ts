import { API_BASE_URL, apiFetch } from "./api/apiBaseUrl";

export interface FrontendVersionInfo {
  app: "brdr-viewers";
  version: string;
  git_commit: string;
  build_date: string;
}

export interface BackendVersionInfo {
  service: string;
  version: string;
  git_commit: string;
  build_date: string;
  brdr_version: string;
  python_version: string;
}

export const FRONTEND_VERSION: FrontendVersionInfo = {
  app: "brdr-viewers",
  version: __APP_VERSION__,
  git_commit: __APP_GIT_COMMIT__,
  build_date: __APP_BUILD_DATE__,
};

export async function fetchBackendVersion(): Promise<BackendVersionInfo | null> {
  try {
    const response = await apiFetch(`${API_BASE_URL}/version`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    return (await response.json()) as BackendVersionInfo;
  } catch {
    return null;
  }
}

/** True when frontend and webservice come from different releases or commits. */
export function isVersionMismatch(backend: BackendVersionInfo | null): boolean {
  if (!backend) return false;
  if (backend.version !== FRONTEND_VERSION.version) return true;
  const known = (commit: string) => commit !== "" && commit !== "unknown";
  return (
    known(backend.git_commit) &&
    known(FRONTEND_VERSION.git_commit) &&
    backend.git_commit !== FRONTEND_VERSION.git_commit
  );
}
