# Build info shown in /version and the viewers' version badge, e.g.:
#   docker build --build-arg BRDR_GIT_COMMIT=$(git describe --always --dirty --abbrev=12 --exclude='*') \
#                --build-arg BRDR_BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ) -t brdr-aligner .
ARG BRDR_GIT_COMMIT=
ARG BRDR_BUILD_DATE=

FROM node:20-bookworm-slim AS viewer-build
ARG BRDR_GIT_COMMIT
ARG BRDR_BUILD_DATE

WORKDIR /app/viewer
COPY apps/brdr-viewers/package.json apps/brdr-viewers/package-lock.json ./
RUN npm ci
COPY apps/brdr-viewers/ ./
# The Vite config reads the default bulk dataset during the production build.
COPY data/dossiers.geojson /data/dossiers.geojson
# The Vite config reads the release version from the repository VERSION file.
COPY VERSION /VERSION
RUN BRDR_GIT_COMMIT=$BRDR_GIT_COMMIT BRDR_BUILD_DATE=$BRDR_BUILD_DATE npm run build

FROM python:3.12-slim
ARG BRDR_GIT_COMMIT
ARG BRDR_BUILD_DATE
ENV BRDR_GIT_COMMIT=$BRDR_GIT_COMMIT \
    BRDR_BUILD_DATE=$BRDR_BUILD_DATE

WORKDIR /app
RUN python -m pip install --upgrade pip
RUN python -m pip install fastapi uvicorn brdr==0.19.0 shapely pydantic geojson_pydantic

COPY services/brdr-api/brdr_webservice.py brdr_webservice.py
COPY services/brdr-api/brdr_webservice_typings.py brdr_webservice_typings.py
COPY services/brdr-api/brdr_webservice_version.py brdr_webservice_version.py
COPY services/brdr-api/brdr_webservice_auth.py brdr_webservice_auth.py
COPY VERSION VERSION
COPY --from=viewer-build /app/viewer/dist ./frontend_dist

# Access control (see brdr_webservice_auth.py). Set these as app settings / secrets
# in Azure, never in the image:
#   BRDR_AUTH_USERS="user:password[,user2:password2]"   users for the /login page
#   BRDR_API_KEYS="key1[,key2]"                         X-API-Key for other apps
EXPOSE 80
ENTRYPOINT ["python", "brdr_webservice.py"]

