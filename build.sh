#!/bin/sh
set -eu

npm ci --registry=https://registry.npmjs.org/

VERSION_ID="${TRAE_VERSION_ID:-local}"
if [ -f scripts/prepare-assets-version.mjs ]; then
  VERSION_ID="$(node scripts/prepare-assets-version.mjs)"
fi

npx vite build --base "/_assets/${VERSION_ID}/"

mkdir -p dist
npx esbuild src/server/main.ts --bundle --platform=node --format=esm --outfile=dist/server.mjs

rm -rf dist/assets
cp -R __trae_deploy_assets__/assets dist/assets
cp __trae_deploy_assets__/.vite/manifest.json dist/manifest.json
cp config.json dist/config.json
mkdir -p dist/data
cp data/sector-map.json dist/data/sector-map.json
cp run.sh dist/run.sh
chmod +x dist/run.sh

npx tsx scripts/scan-secret.ts
