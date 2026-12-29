#!/usr/bin/env bash
# Install reviewed official Linux amd64 binary inside the private project (not system-wide).
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  echo "This pinned helper supports Linux x86_64 / WSL only. See official releases for other architectures." >&2
  exit 1
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl --fail --show-error --silent --location --proto '=https' --tlsv1.2 'https://github.com/livekit/livekit/releases/download/v1.14.1/livekit_1.14.1_linux_amd64.tar.gz' -o "$tmp/livekit.tar.gz"
printf '29343c0fec9fd0ef87e68fd339eb7aae4b8c9c22217db7b5695bb0290f91eb54  %s\n' "$tmp/livekit.tar.gz" | sha256sum --check -
tar -xzf "$tmp/livekit.tar.gz" -C "$tmp" livekit-server LICENSE
mkdir -p .tools/livekit
install -m 755 "$tmp/livekit-server" .tools/livekit/livekit-server
install -m 644 "$tmp/LICENSE" .tools/livekit/LICENSE
.tools/livekit/livekit-server --version
echo "Use LIVEKIT_TEST_BINARY=\$PWD/.tools/livekit/livekit-server npm run demo:local"
