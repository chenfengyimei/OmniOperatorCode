#!/usr/bin/env bash
# Explicit, ephemeral hosted runner only. Never use a developer's Docker engine.
set -euo pipefail
[[ "${GITHUB_EVENT_NAME:-}" == workflow_dispatch && "${GITHUB_REF:-}" == refs/heads/main ]] || exit 3
[[ "${GITHUB_ACTIONS:-}" == true && "${OMNI_RUNNER_KIND:-}" == github-hosted ]] || exit 3
[[ "${OMNI_PRODUCT_ACCEPTANCE:-}" == hosted-ubuntu-x64 && "${RUNNER_OS:-}" == Linux && "${RUNNER_ARCH:-}" == X64 ]] || exit 3
[[ -z "${OPENCODE_GO_API_KEY:-}" && -z "${OMNI_GIT_PROFILE:-}" && -z "${OMNI_CONTAINER_FIXTURE:-}" ]] || exit 3
[[ "$(uname -m)" == x86_64 && -d "$RUNNER_TEMP" && "$RUNNER_TEMP" == /* ]] || exit 3
test ! -e /.dockerenv || exit 3
umask 077
engine=(/usr/bin/docker --host=unix:///var/run/docker.sock)
empty_engine(){
  local containers
  containers="$("${engine[@]}" ps -aq)"
  test -z "$containers" || exit 3
}
empty_engine
dir=$(mktemp -d "$RUNNER_TEMP/omni-engineering-XXXXXXXX")
trap 'rm -rf "$dir"' EXIT
# System toolchain and package verification happen outside the workload.
sudo apt-get -q update
sudo apt-get install -y --no-install-recommends build-essential golang-go golang-1.22-go rustc openjdk-21-jdk-headless clangd-18 python3
node scripts/product-package.mjs > "$dir/kit.json"
kit=$(node -p "require(process.argv[1]).path" "$dir/kit.json")
"$kit/bin/node" "$kit/verify.mjs" > "$dir/result.json"
node scripts/product-report.mjs "$kit/manifest.json" "$dir/result.json"
"$kit/bin/node" scripts/product-install.test.mjs "$kit"
# Always bind the packaged Node and Ubuntu tools, even if other SDKs exist.
PATH="$kit/bin:/usr/bin:/bin" bash scripts/build-engineering-fixture.sh "$dir/image.json"
empty_engine
export OMNI_CONTAINER_FIXTURE="$dir/image.json"
export OMNI_ENGINEERING_MATRIX=1
node scripts/product-platform-lab.mjs
empty_engine
image=$(node -p "require(process.argv[1]).image" "$dir/image.json")
[[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 3
"${engine[@]}" image rm "$image"
echo "Linux product checks passed · isolated local containers released"
