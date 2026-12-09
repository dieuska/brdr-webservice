// On the Vite dev server (port 517x) requests go through the dev proxy; otherwise
// the API is served from the same origin as the viewer.
export const API_BASE_URL =
  import.meta.env.VITE_BRDR_API_BASE_URL ??
  (/^517\d$/.test(window.location.port) ? "" : window.location.origin);
