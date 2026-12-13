#!/usr/bin/env bash
# Run only inside a disposable Linux lab with a local Docker daemon.
set -euo pipefail
test "$(uname -s)" = Linux && test "$(id -u)" != 0 || exit 1
test "$(node -v)" = v24.16.0
test "$#" = 1 && test ! -e "$1" || exit 2
out="$1"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
binary="$(command -v node)"
buildroot(){
 cd "$root"
 mkdir -p usr/bin usr/lib tmp work
 ln -s usr/bin bin
 chmod 1777 tmp
 tools=( "$binary" /usr/bin/{dash,ls,cat,grep,find,sort,sleep,timeout,wc,env,mkdir,printf,rm,mv,cp,diff,head,tail,sed,git,python3,go,rustc,gcc,clangd-18} /usr/lib/git-core/git-{receive,upload}-pack "$(gcc -print-prog-name=cc1)" )
 for tool in "${tools[@]}"; do
   test -x "$tool"
   cp -L --parents "$tool" .
   { ldd "$tool" 2>/dev/null || true; } | awk '{for(i=1;i<=NF;i++)if($i ~ /^\//)print $i}' | xargs -r cp -L --parents -t .
 done
 cp -L "$binary" usr/bin/node.tmp
 mv usr/bin/node.tmp usr/bin/node
 ln -s dash usr/bin/sh
 cp -R /usr/lib/{python3.12,rustlib,go-1.22} usr/lib/
 tar cf - . | /usr/bin/docker --host=unix:///var/run/docker.sock import -
}
image="$(buildroot)"
[[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]]
set -C
printf '{"image":"%s","executableDigest":"%s"}\n' "$image" "$(sha256sum "$binary"|cut -c1-64)" > "$out"
printf 'Fixture %s\n' "$image"
