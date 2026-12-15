#!/bin/sh

docker build -f Dockerfile . -t brdr-webservice \
  --build-arg BRDR_GIT_COMMIT="$(git describe --always --dirty --abbrev=12 --exclude='*' 2>/dev/null || echo unknown)" \
  --build-arg BRDR_BUILD_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
