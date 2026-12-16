import { defineConfig, type Connect } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";
import { existsSync, readFileSync } from "fs";
import { execSync } from "child_process";

// Build info shown in the viewers (see src/version.ts). In Docker the commit comes
// from the BRDR_GIT_COMMIT build arg because .git is not part of the build context.
function readAppVersion(): string {
  const versionFile = resolve(__dirname, "../../VERSION");
  return existsSync(versionFile) ? readFileSync(versionFile, "utf8").trim() : "unknown";
}

function readGitCommit(): string {
  if (process.env.BRDR_GIT_COMMIT) return process.env.BRDR_GIT_COMMIT;
  try {
    return execSync("git describe --always --dirty --abbrev=12 --exclude=*", {
      cwd: __dirname,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

const buildInfo = {
  __APP_VERSION__: JSON.stringify(readAppVersion()),
  __APP_GIT_COMMIT__: JSON.stringify(readGitCommit()),
  __APP_BUILD_DATE__: JSON.stringify(process.env.BRDR_BUILD_DATE || new Date().toISOString()),
};

const dossiersPath = resolve(__dirname, "../../data/dossiers.geojson");

// The dev server forwards API calls to the webservice, so the viewer and API share
// one origin and the browser sends the login (Basic auth) along with them.
const apiTarget = process.env.BRDR_API_PROXY_TARGET || "http://127.0.0.1:8088";
const apiProxy = {
  "/adpf": apiTarget,
  "/aligner": apiTarget,
  "/version": apiTarget,
  "/login": apiTarget,
  "/logout": apiTarget,
  "/auth": apiTarget,
};

const redirectViewer: Connect.NextHandleFunction = (req, res, next) => {
  if (req.url === "/viewer" || req.url === "/viewer/") {
    res.statusCode = 307;
    res.setHeader("Location", "/grb-viewer");
    res.end();
    return;
  }
  next();
};

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [
    react(),
    {
      name: "bulk-dossiers-data",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url?.split("?")[0] === "/dossiers.geojson") {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/geo+json");
            res.end(readFileSync(dossiersPath, "utf8"));
            return;
          }
          next();
        });
      },
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "dossiers.geojson",
          source: readFileSync(dossiersPath, "utf8"),
        });
      },
    },
    {
      name: "viewer-redirect",
      configureServer(server) {
        server.middlewares.use(redirectViewer);
      },
      configurePreviewServer(server) {
        server.middlewares.use(redirectViewer);
      },
    },
  ],
  base: "/",
  define: buildInfo,
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  build: {
    rollupOptions: {
      input: {
        frontendHome: resolve(__dirname, "index.html"),
        businessHome: resolve(__dirname, "business-home.html"),
        bulkDossiers: resolve(__dirname, "bulk-dossiers.html"),
        grbViewer: resolve(__dirname, "grb-viewer.html"),
        crsViewer: resolve(__dirname, "crs-viewer.html"),
        viewerWfs: resolve(__dirname, "brk-viewer.html"),
        geoLifecycleManager: resolve(__dirname, "geolifecyclemanager.html"),
        lineLifecycle: resolve(__dirname, "line-lifecycle.html"),
        heritageLifecycle: resolve(__dirname, "erfgoed-lifecycle.html"),
        alignmentMfe: resolve(__dirname, "alignment-mfe.html"),
        alignmentMfeWfs: resolve(__dirname, "alignment-mfe-wfs.html"),
        alignmentMfeSimple: resolve(__dirname, "alignment-mfe-simple.html"),
        alignmentMfeWfsSimple: resolve(__dirname, "alignment-mfe-wfs-simple.html"),
      },
    },
  },
}));


