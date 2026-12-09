# BRDR Webservice (Proof of Concept)
Webservice to align thematic features to GRB reference features, based on [brdr](https://github.com/OnroerendErfgoed/brdr).

## Documentation
- GitHub Pages: https://dieuska.github.io/brdr-webservice/
- Run locally guide: https://dieuska.github.io/brdr-webservice/run-locally.html
- API and viewer guide: https://dieuska.github.io/brdr-webservice/api-viewer.html
- MFE integration guide: https://dieuska.github.io/brdr-webservice/mfe-integration.html

## Current Architecture
- Backend: FastAPI (`services/brdr-api`) with one alignment endpoint: `/aligner`.
- `/aligner` supports optional feature metadata in `properties` for lifecycle-driven evaluation.
- Frontend: React + OpenLayers app (`apps/brdr-viewers`) with two distinct frontend roles:
  - **Host viewers**: demo apps with their own map, geometry selection, import/export, and embedded BRDR alignment
  - **BRDR alignment MFE's**: reusable alignment micro-frontends for embedding in another host application
- Optional MapStore integration: everything is isolated in the local, ignored `mapstore/` folder and is intentionally not part of the committed application.
- Development and Azure helper commands are documented in [`docs_src/development.qmd`](docs_src/development.qmd) and live in `deploy/azure/`.
- Azure-specific deployment definitions live in `deploy/azure/`.

### Frontend Routes

Host viewers:
- `/grb-viewer` (GRB demo host)
- `/brk-viewer` (BRK/WFS demo host)

Reusable BRDR alignment MFE's:
- `/alignment-mfe.html` (GRB alignment micro-frontend, full workflow)
- `/alignment-mfe-simple.html` (GRB alignment micro-frontend, compact workflow)
- `/alignment-mfe-wfs.html` (BRK/WFS alignment micro-frontend, full workflow)
- `/alignment-mfe-wfs-simple.html` (BRK/WFS alignment micro-frontend, compact workflow)

Landing page:
- `/` overview page linking to host viewers, MFE variants, and backend docs

## Quick Start (Local)
```powershell
.\start-local.ps1
```

Or:

```cmd
start-local.cmd
```

Then open:
- Viewer (dev): http://127.0.0.1:5173
- API docs: http://127.0.0.1:80/docs

## Frontend Build (manual)
```powershell
cd apps\brdr-viewers
npm install
npm run build
```

## Quick Start (Docker)
```bash
./build.sh   # docker build with version build info (git commit + build date)
docker run --rm -p 80:80 --name brdr-webservice brdr-webservice
```

Docker image includes:
- backend API on `http://127.0.0.1:80`
- bundled frontend landing page on `http://127.0.0.1:80/`
- bundled host viewers on `http://127.0.0.1:80/grb-viewer` and `http://127.0.0.1:80/brk-viewer`
- bundled BRDR alignment MFE's on:
  - `http://127.0.0.1:80/alignment-mfe.html`
  - `http://127.0.0.1:80/alignment-mfe-simple.html`
  - `http://127.0.0.1:80/alignment-mfe-wfs.html`
  - `http://127.0.0.1:80/alignment-mfe-wfs-simple.html`

## Quick Check
```bash
curl -X GET http://127.0.0.1:80/ -H "accept: application/json"
```

## Local API Docs
- Swagger UI: http://127.0.0.1:80/docs

## Versioning
Webservice and viewers share one release version, kept in the root `VERSION` file
([semantic versioning](https://semver.org/)). Each build also records its git commit
(with a `-dirty` suffix for uncommitted changes) and build date.

Where to see the version:
- `GET /version`: release version, git commit, build date, brdr library version and Python version.
- Every API response carries an `X-BRDR-Webservice-Version` header.
- Swagger UI (`/docs`) shows the version in its title.
- Every viewer page shows a small `vX.Y.Z` badge bottom-left. Hover it for frontend/API commit
  and brdr version; click it to copy the full version info for a bug report. The badge turns
  yellow with ⚠ when frontend and webservice come from different builds. In the browser console
  the same info is available as `window.brdrVersion`. Embedded MFE's (iframes) only log it to the console.

Making a release:
1. Bump `VERSION` and run `npm version <x.y.z> --no-git-tag-version` in `apps/brdr-viewers`
   (a test checks both stay equal).
2. Commit, then tag: `git tag v<x.y.z>` and `git push --tags`.
3. Build the image with `./build.sh` so the commit and build date are embedded.

## Commit/Deploy Checklist
- Run frontend build: `npm run build` in `apps/brdr-viewers`.
- Validate backend starts: `python services/brdr-api/brdr_webservice.py`.
- Verify bundled viewer URL: `http://127.0.0.1:80/`.
- Verify required host viewer and MFE URLs resolve after deploy.
- Verify Docker image build succeeds with current `Dockerfile`.








