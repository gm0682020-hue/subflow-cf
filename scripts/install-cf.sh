#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${SUBFLOW_REPO_URL:-https://github.com/gm0682020-hue/subflow-cf.git}"
BRANCH="${SUBFLOW_BRANCH:-main}"
TARGET_DIR="${SUBFLOW_DIR:-$(pwd)/subflow-cf}"

ensure_git() {
  if command -v git >/dev/null 2>&1; then return 0; fi
  if command -v brew >/dev/null 2>&1; then
    brew install git
  elif command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update && sudo apt-get install -y git curl ca-certificates
  else
    echo "Please install Git and re-run." >&2
    exit 1
  fi
}

ensure_node22() {
  if command -v node >/dev/null 2>&1; then
    local major
    major="$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
    if [ "$major" -ge 22 ]; then return 0; fi
  fi
  if command -v brew >/dev/null 2>&1; then
    brew install node@22
  else
    echo "Node.js >= 22.0.0 is required. Install Node 22 LTS from https://nodejs.org/ and re-run." >&2
    exit 1
  fi
}

ensure_git
ensure_node22

if [ -f "packages/worker/wrangler.jsonc" ] && [ -f "package.json" ]; then
  WORK_DIR="$(pwd)"
else
  WORK_DIR="$TARGET_DIR"
  if [ ! -d "$WORK_DIR/.git" ]; then
    echo "Cloning $REPO_URL -> $WORK_DIR..."
    git clone --branch "$BRANCH" --depth 1 "$REPO_URL" "$WORK_DIR"
  fi
fi

cd "$WORK_DIR"
if [ ! -f "node_modules/wrangler/bin/wrangler.js" ]; then
  echo "Installing workspace dependencies..."
  npm ci
fi

npm run build --workspace=@subflow/installer
exec node packages/installer/dist/cli.js --dir "$WORK_DIR" "$@"
