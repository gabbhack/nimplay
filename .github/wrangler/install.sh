#!/usr/bin/env bash
set -euo pipefail

export NPM_CONFIG_USERCONFIG="$PWD/.npmrc"
cd .github/wrangler
# Remove the CLI-only ws override when Miniflare takes >=8.23.4.
npm ci --ignore-scripts --no-audit
npm audit signatures
npm audit --audit-level=high
