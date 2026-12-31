#!/usr/bin/env bash
# Explicit, ephemeral hosted runner only. Never use a developer's Docker engine.
set -euo pipefail
node scripts/product-platform-lab.mjs --check-host || exit 3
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
sudo apt-get install -y --no-install-recommends build-essential golang-go golang-1.22-go rustc openjdk-21-jdk-headless clangd-18 python3 python3-pytest python3-iniconfig python3-packaging python3-pluggy python3-pkg-resources ripgrep jq patch tree curl ca-certificates zsh cargo cmake python3-pip python3-setuptools python3-wheel ninja-build zip unzip
node scripts/product-package.mjs > "$dir/kit.json"
kit=$(node -p "require(process.argv[1]).path" "$dir/kit.json")
"$kit/bin/node" "$kit/verify.mjs" > "$dir/result.json"
node scripts/product-report.mjs "$kit/manifest.json" "$dir/result.json"
"$kit/bin/node" scripts/product-install.test.mjs "$kit"
# Always bind the packaged Node and Ubuntu tools, even if other SDKs exist.
PATH="$kit/bin:/usr/bin:/bin" bash scripts/build-engineering-fixture.sh "$dir/image.json"
empty_engine
mkdir -m700 "$dir/engine"
install -m600 "$dir/image.json" "$dir/engine/fixture.json"
node scripts/web-execution.test.mjs --dedicated-guest "$dir/engine"
empty_engine
export OMNI_CONTAINER_FIXTURE="$dir/image.json"
export OMNI_ENGINEERING_MATRIX=1
OMNI_FRESH_CLI=1 node scripts/product-platform-lab.mjs
empty_engine
pnpm exec vitest run tests/engineering/workbench.test.ts
empty_engine
image=$(node -p "require(process.argv[1]).image" "$dir/image.json")
[[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]] || exit 3
"${engine[@]}" image rm "$image"
echo "Linux product checks passed · isolated local containers released"
