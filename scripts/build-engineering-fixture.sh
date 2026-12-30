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
typescript="${OMNI_FIXTURE_TYPESCRIPT:-$PWD/node_modules/typescript}"
typescript="$(realpath "$typescript")"
test "$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).version' "$typescript/package.json")" = 6.0.3
test -r "$typescript/lib/tsc.js"
buildroot(){
 cd "$root"
 mkdir -p usr/bin usr/lib tmp work
 ln -s usr/bin bin
 chmod 1777 tmp
 tools=( "$binary" /usr/bin/{bash,awk,basename,cut,dirname,make,pwd,sha256sum,tee,tr,uniq,xargs,dash,ls,cat,grep,find,sort,sleep,timeout,wc,env,mkdir,printf,rm,mv,cp,diff,head,tail,sed,git,python3,go,rustc,gcc,g++,as,ld,script,clangd-18} /usr/lib/git-core/git-{receive,upload}-pack "$(gcc -print-prog-name=cc1)" "$(g++ -print-prog-name=cc1plus)" "$(gcc -print-prog-name=collect2)" )
 tools+=( /usr/bin/{rg,jq,patch,tree,base64,chmod,cmp,date,du,gzip,nl,od,paste,readlink,realpath,seq,split,stat,tar,touch} )
 for tool in "${tools[@]}"; do
   test -x "$tool"
   cp -L --parents "$tool" .
   { ldd "$tool" 2>/dev/null || true; } | awk '{for(i=1;i<=NF;i++)if($i ~ /^\//)print $i}' | xargs -r cp -L --parents -t .
 done
 cp -L "$binary" usr/bin/node.tmp
 mv usr/bin/node.tmp usr/bin/node
 ln -s dash usr/bin/sh
 ln -s python3 usr/bin/python
 # Pin only the JDK runtime, compiler and configuration. Keep the same
 # paths across Debian architecture suffixes. No Maven, downloads or host mounts.
 jdk="/usr/lib/jvm/java-21-openjdk-$(dpkg --print-architecture)"
 mkdir -p usr/lib/jvm/omni/bin
 cp -L "$jdk"/bin/{java,javac} usr/lib/jvm/omni/bin/
 cp -RL "$jdk"/conf usr/lib/jvm/omni/
 mkdir -p usr/lib/jvm/omni/lib
 for part in "$jdk"/lib/*; do
   [[ "${part##*/}" = src.zip ]] || cp -RL "$part" usr/lib/jvm/omni/lib/
 done
 for tool in "$jdk"/bin/{java,javac} "$jdk"/lib/{libjava,libjli,libzip,server/libjvm}.so; do
   ldd "$tool" | awk '{for(i=1;i<=NF;i++)if($i ~ /^\/(usr\/)?lib\// && $i !~ /\/jvm\//)print $i}' | xargs -r cp -L --parents -t .
 done
 ln -s ../lib/jvm/omni/bin/java usr/bin/java
 ln -s ../lib/jvm/omni/bin/javac usr/bin/javac
 ln -s gcc usr/bin/cc
 ln -s g++ usr/bin/c++
 arch="$(gcc -dumpmachine)"
 cp -RL /usr/include usr/
 cp -RL /usr/lib/gcc usr/lib/
 cp -L --parents /usr/lib/"$arch"/{crt*.o,Scrt1.o,libc.so,libc_nonshared.a,libm.so,libm.so.6,libstdc++.so.6,libgcc_s.so.1} .
 # Debian-style split packages use a relative go/src symlink and absolute
 # paths in the libc/libm linker scripts. Preserve those aliases offline.
 cp -L --parents /usr/lib/"$arch"/lib{util,rt,pthread,dl}.a .
 cp -L --parents /lib/"$arch"/lib{m,mvec}.so.* .
 cp -L --parents /usr/lib/"$arch"/libmvec.so.1 .
 mkdir -p usr/share/typescript
 cp -R "$typescript"/{lib,package.json,LICENSE.txt} usr/share/typescript/
 printf '%s\n' '#!/bin/sh' 'exec /usr/bin/node /usr/share/typescript/lib/tsc.js "$@"' >usr/bin/tsc
 chmod 755 usr/bin/tsc
 cp -R /usr/share/go-1.22 usr/share/
 # Pin the Go standard runtime cache inside the image. The test makes
 # a private writable copy for the one offline compiler invocation.
 env -i HOME="$root" PATH=/usr/bin:/bin GOROOT=/usr/lib/go-1.22 CGO_ENABLED=0 \
   GOCACHE="$root/usr/share/go-cache" GOENV=off GO111MODULE=off GOPROXY=off \
   GOTOOLCHAIN=local /usr/bin/go list -deps -export runtime >/dev/null
 cp -L --parents /usr/lib/python3.12/lib-dynload/*.so .
 for so in /usr/lib/python3.12/lib-dynload/*.so;do ldd "$so" 2>/dev/null || true; done | awk '{for(i=1;i<=NF;i++)if($i ~ /^\//)print $i}'|sort -u|xargs -r cp -L --parents -t .
 cp -R /usr/lib/{python3.12,rustlib,go-1.22} usr/lib/
 tar cf - . | /usr/bin/docker --host=unix:///var/run/docker.sock import -
}
image="$(buildroot)"
[[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]]
# A containerd import can defer materializing the layer until the first
# container is created. Prepare that layer before publishing the fixture.
# This disposable container is never started. Full provider qualification,
# admission, command deadlines and the first application case stay intact.
engine=(/usr/bin/docker --host=unix:///var/run/docker.sock)
prepare_layer() (
  set -euo pipefail
  started=$SECONDS
  name="omni-prepare-$(cat /proc/sys/kernel/random/uuid)"
  cidfile="$root/layer.cid"
  cleanup() {
    if [[ -s "$cidfile" ]]; then
      id="$(cat "$cidfile")"
      [[ "$id" =~ ^[a-f0-9]{64}$ ]] || exit 3
      [[ "$("${engine[@]}" inspect --type container --format '{{.Name}} {{.Image}} {{.State.Status}}' "$id")" == "/$name $image created" ]] || exit 3
      [[ "$("${engine[@]}" container rm "$id")" == "$id" ]] || exit 3
    fi
  }
  trap cleanup EXIT
  "${engine[@]}" create --pull=never --name "$name" --cidfile "$cidfile" \
    --read-only --network=none --cap-drop=ALL --security-opt=no-new-privileges \
    --pids-limit=16 --memory=256m --user=65534:65534 "$image" /usr/bin/node --version >/dev/null
  test -s "$cidfile"
  printf 'Fixture layer prepared in %ss, no process launched\n' "$((SECONDS-started))"
)
prepare_layer
set -C
printf '{"image":"%s","executableDigest":"%s"}\n' "$image" "$(sha256sum "$binary"|cut -c1-64)" > "$out"
printf 'Fixture %s\n' "$image"
