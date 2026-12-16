// Shared dark header for every demo page: brand, current page, demo menu, version
// and (when the login is enabled) the signed-in user with a logout link.
// Styles live in base.css (.brdr-site-*). Not rendered inside iframes (embedded MFE).
import { API_BASE_URL } from "./api/apiBaseUrl";
import brdrqLogo from "./assets/brdrq-logo.svg";
import "./base.css";

interface PageLink {
  slug: string;
  title: string;
  description: string;
}

const BASE = import.meta.env.BASE_URL;

const DEMOS: PageLink[] = [
  { slug: "grb-viewer", title: "GRB-viewer", description: "Tekenen en aligneren op GRB (Vlaanderen)" },
  { slug: "crs-viewer", title: "CRS-viewer", description: "Lambert 72 → Lambert 2008 corrigeren" },
  { slug: "brk-viewer", title: "BRK-viewer", description: "Nederlandse BRK via WFS" },
  { slug: "geolifecyclemanager", title: "GeoLifecycle", description: "Geometrieën doorheen AdpF-versies" },
  { slug: "line-lifecycle", title: "Lifecycle van een lijn", description: "Lijnen doorheen de tijd" },
  { slug: "erfgoed-lifecycle", title: "Erfgoed-lifecycle", description: "Erfgoedafbakening actualiseren" },
  { slug: "bulk-dossiers", title: "Batchverwerking", description: "Veel dossiers tegelijk controleren" },
];

const COMPONENTS: PageLink[] = [
  { slug: "alignment-mfe", title: "Alignering met grafiek (GRB)", description: "Bouwsteen voor je eigen viewer" },
  { slug: "alignment-mfe-simple", title: "Snelle alignering (GRB)", description: "Enkel de voorspellingen" },
  { slug: "alignment-mfe-wfs", title: "Alignering met grafiek (BRK)", description: "Bouwsteen voor WFS-referenties" },
  { slug: "alignment-mfe-wfs-simple", title: "Snelle alignering (BRK)", description: "Enkel de voorspellingen" },
];

const OTHER: PageLink[] = [
  { slug: "index", title: "Demo-overzicht", description: "Alle demo's en documentatie" },
  { slug: "business-home", title: "Over BRDR", description: "Waarom BRDR, voor wie" },
];

function currentSlug(): string {
  const path = window.location.pathname.slice(BASE.length - 1).replace(/^\/+|\/+$/g, "");
  return path.replace(/\.html$/, "") || "index";
}

function href(slug: string): string {
  return slug === "index" ? BASE : `${BASE}${slug}.html`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  children: (Node | string)[] = []
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function menuSection(title: string, links: PageLink[], slug: string): Node[] {
  return [
    el("h3", { textContent: title }),
    ...links.map((link) => {
      const a = el("a", { href: href(link.slug) }, [link.title, el("small", { textContent: link.description })]);
      if (link.slug === slug) a.setAttribute("aria-current", "page");
      return a;
    }),
  ];
}

export interface SiteHeader {
  versionSlot: HTMLElement;
}

export function renderSiteHeader(): SiteHeader {
  const slug = currentSlug();
  const page = [...DEMOS, ...COMPONENTS, ...OTHER].find((link) => link.slug === slug);

  const menu = el("details", { className: "brdr-site-menu" }, [
    el("summary", { textContent: "Demo's" }),
    el("nav", { className: "brdr-site-menu-panel" }, [
      ...menuSection("Demo's", DEMOS, slug),
      ...menuSection("Bouwstenen", COMPONENTS, slug),
      ...menuSection("Meer", OTHER, slug),
    ]),
  ]);
  menu.querySelector("nav")?.setAttribute("aria-label", "Demo's");
  // Close the menu when clicking elsewhere or pressing Escape.
  document.addEventListener("click", (event) => {
    if (menu.open && !menu.contains(event.target as Node)) menu.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menu.open) {
      menu.open = false;
      menu.querySelector("summary")?.focus();
    }
  });

  const versionSlot = el("span");
  const userSlot = el("span", { className: "brdr-site-user" });

  const header = el("header", { className: "brdr-site-header" }, [
    el("a", { className: "brdr-site-brand", href: BASE, title: "Naar het demo-overzicht" }, [
      el("img", { src: brdrqLogo, alt: "", width: 22, height: 22 }),
      "BRDR demo",
    ]),
    ...(page && slug !== "index" ? [el("span", { className: "brdr-site-title", textContent: page.title })] : []),
    el("span", { className: "brdr-site-spacer" }),
    menu,
    versionSlot,
    userSlot,
  ]);

  document.documentElement.classList.add("has-site-header");
  document.body.prepend(header);
  void showUser(userSlot);
  return { versionSlot };
}

async function showUser(slot: HTMLElement) {
  try {
    const response = await fetch(`${API_BASE_URL}/auth/session`, { headers: { Accept: "application/json" } });
    if (!response.ok) return;
    const session = (await response.json()) as { auth_enabled?: boolean; user?: string | null };
    if (!session.user) return;
    slot.append(el("span", { textContent: session.user }), el("a", { href: `${API_BASE_URL}/logout`, textContent: "Afmelden" }));
  } catch {
    // Older webservice without /auth/session: no user info.
  }
}
