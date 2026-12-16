// Shows the shared site header and the frontend + webservice version on every
// page, for bug reports. Import once per page entry point (first import).
// Inside an iframe (embedded MFE) nothing is drawn to keep the host UI clean; the
// version is then only logged to the console. Pages can opt out of the header
// with <html data-site-header="off"> (they then get a small corner badge).
// Everything is also available as `window.brdrVersion` in the browser console.
import { renderSiteHeader } from "./siteHeader";
import {
  FRONTEND_VERSION,
  fetchBackendVersion,
  isVersionMismatch,
  type BackendVersionInfo,
} from "./version";

declare global {
  interface Window {
    brdrVersion?: {
      frontend: typeof FRONTEND_VERSION;
      backend: BackendVersionInfo | null;
    };
  }
}

function shortCommit(commit: string): string {
  return commit.replace(/^([0-9a-f]{7})[0-9a-f]*/, "$1");
}

function describe(version: string, commit: string): string {
  return commit && commit !== "unknown"
    ? `${version} (${shortCommit(commit)})`
    : version;
}

function renderBadge(backend: BackendVersionInfo | null, slot: HTMLElement | null) {
  const mismatch = isVersionMismatch(backend);
  const parts = [`frontend ${describe(FRONTEND_VERSION.version, FRONTEND_VERSION.git_commit)}`];
  parts.push(
    backend
      ? `api ${describe(backend.version, backend.git_commit)} · BRDR ${backend.brdr_version}`
      : "api niet bereikbaar"
  );

  const badge = document.createElement("button");
  badge.type = "button";
  badge.className = "brdr-version-badge";
  const prefix = mismatch ? "⚠ " : "";
  const compactText = `${prefix}v${FRONTEND_VERSION.version}`;
  const detailText = prefix + parts.join(" · ");
  // Compact by default so it does not cover page content; details on hover/focus.
  badge.textContent = compactText;
  const showDetails = () => (badge.textContent = detailText);
  const showCompact = () => (badge.textContent = compactText);
  badge.addEventListener("mouseenter", showDetails);
  badge.addEventListener("focus", showDetails);
  badge.addEventListener("mouseleave", showCompact);
  badge.addEventListener("blur", showCompact);
  badge.title =
    (mismatch ? "Frontend en webservice komen uit een verschillende build.\n" : "") +
    `Frontend build: ${FRONTEND_VERSION.build_date}\n` +
    (backend ? `Webservice build: ${backend.build_date}\n` : "") +
    "Klik om de versie-info te kopiëren (voor een bugmelding).";
  badge.addEventListener("click", async () => {
    const text = JSON.stringify(window.brdrVersion, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      badge.textContent = "Versie-info gekopieerd";
      window.setTimeout(showCompact, 1500);
    } catch {
      console.info(text);
    }
  });

  if (slot) {
    badge.className = `brdr-site-version${mismatch ? " is-mismatch" : ""}`;
    slot.replaceChildren(badge);
    return;
  }

  Object.assign(badge.style, {
    zIndex: "2147483000",
    padding: "2px 8px",
    font: "11px/1.6 system-ui, sans-serif",
    color: mismatch ? "#5c3b00" : "#3d4451",
    background: mismatch ? "#ffd666" : "#ffffff",
    border: "1px solid rgba(0, 0, 0, 0.15)",
    borderRadius: "4px",
    cursor: "copy",
  } satisfies Partial<CSSStyleDeclaration>);

  // Fixed in the corner on desktop; on small screens (where pages scroll) it sits at
  // the end of the page so it never covers buttons.
  const narrow = window.matchMedia("(max-width: 900px)");
  const place = () =>
    Object.assign(
      badge.style,
      narrow.matches
        ? { position: "static", display: "block", margin: "16px auto 12px", left: "", bottom: "" }
        : { position: "fixed", display: "", margin: "0", left: "8px", bottom: "8px" }
    );
  place();
  narrow.addEventListener("change", place);

  document.body.appendChild(badge);
}

async function initVersionBadge() {
  const embedded = window.self !== window.top;
  const wantsHeader = !embedded && document.documentElement.dataset.siteHeader !== "off";
  // Render the header before the version request so the layout does not jump.
  const header = wantsHeader ? renderSiteHeader() : null;

  const backend = await fetchBackendVersion();
  window.brdrVersion = { frontend: FRONTEND_VERSION, backend };
  console.info("[brdr] version", window.brdrVersion);
  if (isVersionMismatch(backend)) {
    console.warn("[brdr] frontend and webservice versions differ", window.brdrVersion);
  }

  if (!embedded) renderBadge(backend, header?.versionSlot ?? null);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => void initVersionBadge(), { once: true });
} else {
  void initVersionBadge();
}
