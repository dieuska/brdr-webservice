// On the Vite dev server (port 517x) requests go through the dev proxy; otherwise
// the API is served from the same origin as the viewer.
export const API_BASE_URL =
  import.meta.env.VITE_BRDR_API_BASE_URL ??
  (/^517\d$/.test(window.location.port) ? "" : window.location.origin);

/**
 * fetch() for webservice calls. When the login session has expired (401) on a
 * top-level page, the browser is sent to the login page and back afterwards.
 * Embedded pages (iframes) just get the 401 response.
 */
export async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);
  if (response.status === 401 && window.self === window.top) {
    const next = window.location.pathname + window.location.search;
    window.location.assign(`${API_BASE_URL}/login?next=${encodeURIComponent(next)}`);
  }
  return response;
}
