#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! command -v npm >/dev/null || ! node --input-type=module -e "import { ready } from './scripts/runtime.mjs'; process.exit(ready(process.versions.node) ? 0 : 1)"; then
  echo '启动需要 Node.js 24.2 及以上和 npm。建议安装 24.4 或更新版本，以便运行完整验收。'
  exit 1
fi
if [[ ! -f node_modules/htmlparser2/package.json || ! -x node_modules/.bin/vite || ! -f node_modules/@modelcontextprotocol/sdk/package.json || ! -f node_modules/quickjs-emscripten/package.json || ! -x node_modules/.bin/oxlint ]]; then
  npm ci --no-audit --no-fund
fi
npm run build
node scripts/local.mjs --today "$@"
