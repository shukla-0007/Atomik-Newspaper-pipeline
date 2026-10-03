# The pipeline's container, for Google Cloud Run Jobs (docs/HOSTING.md). The
# weekly paper run and the 4-hourly feed collection use this one image with
# different arguments. Playwright's own image carries Chromium and every
# system library it needs; its version must match the playwright package in
# package.json — bump both together.
FROM mcr.microsoft.com/playwright:v1.63.0-noble

WORKDIR /app
COPY package.json package-lock.json ./
# Dev dependencies included: tsx runs the TypeScript directly, exactly as on a laptop and in CI.
RUN npm ci --include=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY db ./db

# Playwright's image runs as root, where Chromium runs without its own sandbox
# (Playwright's default); the container is the boundary.
ENTRYPOINT ["/app/node_modules/.bin/tsx"]
# The weekly build: Claude-written papers, resuming whatever a crashed attempt
# already finished. The collect job runs: src/collect.ts
CMD ["src/run.ts", "--ai", "--resume"]
