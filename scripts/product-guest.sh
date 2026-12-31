#!/usr/bin/env bash
# Only provision a dedicated Ubuntu guest. Input: a trusted staged distribution.
set -euo pipefail
trap 'echo "Dedicated guest setup stopped at line $LINENO" >&2' ERR
umask 077
[[ "$#" = 1 && "$1" = --dedicated-ubuntu-24.04 && "$(id -u)" != 0 ]]
. /etc/os-release
[[ "$ID" = ubuntu && "$VERSION_ID" = 24.04 && ! -e /.dockerenv ]]
[[ ! -e "$HOME/omnicode-v2" && ! -e "$HOME/.omnicode-v2" ]]
[[ -x kit/bin/node && -f kit/manifest.json && -f compiler/lib/tsc.js && -f fixture.sh ]]
if ! grep -qi microsoft /proc/sys/kernel/osrelease; then
  ! grep -Eq ' - (9p|virtiofs|drvfs|fuse.sshfs) |aname=drvfs' /proc/self/mountinfo || exit 3
fi
if [[ -S /var/run/docker.sock ]]; then
  test -z "$(sudo -n /usr/bin/docker --host=unix:///var/run/docker.sock ps -aq)" || exit 3
fi
kit/bin/node --input-type=module <<'CHECK'
import {readFileSync, realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const m=JSON.parse(readFileSync('kit/manifest.json'));
assert.equal(m.platform,'linux-'+process.arch);
assert.equal(process.versions.node,'24.16.0');
assert.equal(JSON.parse(readFileSync('compiler/package.json')).version,'6.0.3');
for (const [file,hash] of Object.entries(m.files)) {
 const path=resolve('kit',file);
 assert(path.startsWith(resolve('kit')+'/') && realpathSync(path)===path);
 assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'),hash);
}
CHECK
# Lima may copy the desktop proxy into the login environment. Do not
# propagate it or any host credentials into the privileged package manager.
packages=(docker.io build-essential golang-go golang-1.22-go rustc openjdk-21-jdk-headless clangd-18 git python3 python3-pytest python3-iniconfig python3-packaging python3-pluggy python3-pkg-resources bubblewrap ripgrep jq patch tree curl ca-certificates zsh cargo cmake python3-pip python3-setuptools python3-wheel ninja-build zip unzip)
apt=(sudo -n env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root DEBIAN_FRONTEND=noninteractive
  /usr/bin/apt-get -q -o Acquire::Retries=3 -o Acquire::http::Timeout=30)
"${apt[@]}" -o APT::Update::Error-Mode=any update
# Finish all downloads before modifying the guest. Never repeat an install.
"${apt[@]}" -y --no-install-recommends --download-only install "${packages[@]}"
"${apt[@]}" -y --no-install-recommends --no-download install "${packages[@]}"
sudo -n systemctl enable --now docker
sudo -n usermod -aG docker "$(id -un)"
sg docker -c 'exec /usr/bin/docker --host=unix:///var/run/docker.sock info --format "{{.CgroupVersion}}"' | grep -qx 2
sg docker -c 'export PATH="$PWD/kit/bin:/usr/bin:/bin" OMNI_FIXTURE_TYPESCRIPT="$PWD/compiler"; exec bash fixture.sh image.json'
kit/bin/node --input-type=module <<'CHECK'
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const {image, executableDigest}=JSON.parse(readFileSync('image.json'));
assert.match(image,/^sha256:[0-9a-f]{64}$/);
assert.equal(executableDigest, createHash('sha256').update(readFileSync('kit/bin/node')).digest('hex'));
CHECK
test -f bridge.key && test "$(wc -c < bridge.key)" = 32
mkdir -m700 "$HOME/.omnicode-v2"
install -m600 bridge.key "$HOME/.omnicode-v2/bridge.key"
install -m600 image.json "$HOME/.omnicode-v2/image.json"
mv -T kit "$HOME/omnicode-v2"
