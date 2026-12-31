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
# Provision once, outside the offline execution image. Do not inherit a
# registry token, package-manager settings, plugins or host package caches.
# Install the complete pinned upstream distributions including the licenses.
install_package_cli() {
 local name="$1" version="$2" digest="$3" entry="$4"
 local archive="$root/$name.tgz" dest="usr/share/omni-cli/$name"
 env -i PATH=/usr/bin:/bin /usr/bin/curl --disable --proto '=https' --fail --silent --show-error \
   --retry 2 --max-time 90 --max-filesize 12582912 \
   "https://registry.npmjs.org/$name/-/$name-$version.tgz" --output "$archive"
 printf '%s  %s\n' "$digest" "$archive" | sha512sum --check --status
 mkdir -p "$dest"
 tar -xzf "$archive" --strip-components=1 --no-same-owner --no-same-permissions -C "$dest"
 rm "$archive"
 test -s "$dest/LICENSE" && test -s "$dest/bin/$entry" || return 1
 test -z "$(find "$dest" ! -type f ! -type d -print -quit)"
 printf '%s\n' '#!/bin/sh' "exec /usr/bin/node /$dest/bin/$entry \"\$@\"" >"usr/bin/$name"
 chmod 755 "usr/bin/$name"
}
buildroot(){
 # Command substitution normally clears errexit. A failed digest, package
 # installation or copy must stop before any image can be imported.
 set -euo pipefail
 cd "$root"
 # Sources and executables are public inside the read-only image. Its
 # staging directory on the provisioning host stays private.
 umask 022
 mkdir -p usr/bin usr/lib tmp work
 ln -s usr/bin bin
 chmod 1777 tmp
 tools=( "$binary" /usr/bin/{bash,awk,basename,cut,dirname,make,pwd,sha256sum,tee,tr,uniq,xargs,dash,ls,cat,grep,find,sort,sleep,timeout,wc,env,mkdir,printf,rm,mv,cp,diff,head,tail,sed,git,python3,go,rustc,gcc,g++,as,ld,script,clangd-18} /usr/lib/git-core/git-{receive,upload}-pack "$(gcc -print-prog-name=cc1)" "$(g++ -print-prog-name=cc1plus)" "$(gcc -print-prog-name=collect2)" )
 tools+=( /usr/bin/{rg,jq,patch,tree,zsh,cargo,cmake,ctest,ninja,ar,ranlib,nm,strip,objdump,readelf,base64,chmod,cmp,date,du,gzip,nl,od,paste,readlink,realpath,seq,split,stat,tar,touch} )
 tools+=( /usr/bin/{zip,unzip,curl,uname,whoami,id,which,ln,mktemp,rmdir,false,true,echo,dd,expr,join,comm,expand,fold,fmt,pr,truncate,sha1sum,sha512sum,md5sum} )
 for tool in "${tools[@]}"; do
   test -x "$tool"
   cp -L --parents "$tool" .
   { ldd "$tool" 2>/dev/null || true; } | awk '{for(i=1;i<=NF;i++)if($i ~ /^\//)print $i}' | xargs -r cp -L --parents -t .
 done
 cp -L "$binary" usr/bin/node.tmp
 mv usr/bin/node.tmp usr/bin/node
 ln -s dash usr/bin/sh
 ln -s python3 usr/bin/python
 install_package_cli npm 11.13.0 7119a16a0843580d65160977520e3f5710c974f04afd4fad36d9eb97d917ba716a856c35c78c4be6dc64367eeaccfb957ef5ce997ca31e9330b2e936ba2b1b92 npm-cli.js
 install_package_cli pnpm 11.25.0 5cde925b4f075f725eb71fbae18a42ffe784524789f19b61c731cb8721ec28aaee160e01a8d5af4fedb2a42cdbf300efe23db356b0d4a17b4d63e11f8ab7c956 pnpm.mjs
 install_package_cli yarn 1.22.22 a6b2f7906b721bba3d67d4aff083df04dad64c399707841b7acf00f6b133b7ac24255f2652fa22ae3534329dc6180534e98d17432037ff6fd140556e2bb3137e yarn.js
 printf '%s\n' '#!/bin/sh' 'exec /usr/bin/node /usr/share/omni-cli/npm/bin/npx-cli.js "$@"' >usr/bin/npx
 printf '%s\n' '#!/bin/sh' 'exec /usr/bin/python3 -m pip "$@"' >usr/bin/pip
 chmod 755 usr/bin/{npx,pip}
 ln -s pip usr/bin/pip3
 mkdir -p usr/share usr/lib/python3/dist-packages
 cp -R /usr/share/cmake-*/ usr/share/
 # Follow Ubuntu's installed file lists. Keep module metadata and licenses
 # without inheriting arbitrary site packages or overwriting CLI launchers.
 copy_deb_files() {
   local package="$1" path listing
   dpkg-query -W -f='${db:Status-Status}' "$package" | grep -qx installed
   listing="$(dpkg-query -L "$package")"
   cp -L --parents "/usr/share/doc/$package/copyright" .
   while IFS= read -r path; do
     [[ "$path" == /usr/lib/python3/dist-packages/* ]] || continue
     [[ -f "$path" || -L "$path" ]] || continue
     cp -L --parents "$path" .
   done <<<"$listing"
 }
 python_packages=(python3-pytest python3-iniconfig python3-packaging python3-pluggy python3-pkg-resources python3-pip python3-setuptools python3-wheel)
 for package in "${python_packages[@]}"; do copy_deb_files "$package"; done
 for module in pytest _pytest pip packaging pluggy iniconfig; do
   test -s "usr/lib/python3/dist-packages/$module/__init__.py"
 done
 cp -RL --parents /usr/lib/"$(gcc -dumpmachine)"/zsh .
 if [[ -d /usr/share/python-wheels ]]; then cp -R /usr/share/python-wheels usr/share/; fi
 # Pin the JDK runtime, compiler, archive tools and configuration. Keep the same
 # paths across Debian architecture suffixes. No host runtime mounts.
 jdk="/usr/lib/jvm/java-21-openjdk-$(dpkg --print-architecture)"
 mkdir -p usr/lib/jvm/omni/bin
 cp -L "$jdk"/bin/{java,javac,jar,javap} usr/lib/jvm/omni/bin/
 cp -L "$jdk/release" usr/lib/jvm/omni/
 cp -RL "$jdk"/conf usr/lib/jvm/omni/
 mkdir -p usr/lib/jvm/omni/lib
 for part in "$jdk"/lib/*; do
   [[ "${part##*/}" = src.zip ]] || cp -RL "$part" usr/lib/jvm/omni/lib/
 done
 for tool in "$jdk"/bin/{java,javac,jar,javap} "$jdk"/lib/{libjava,libjli,libzip,server/libjvm}.so; do
   ldd "$tool" | awk '{for(i=1;i<=NF;i++)if($i ~ /^\/(usr\/)?lib\// && $i !~ /\/jvm\//)print $i}' | xargs -r cp -L --parents -t .
 done
 for name in java javac jar javap; do ln -s "../lib/jvm/omni/bin/$name" "usr/bin/$name"; done
 # Maven and Gradle are launcher-plus-library distributions. Both are pinned
 # upstream archives so the sealed image never inherits an apt distribution,
 # host repository links or a version that cannot run on the pinned JDK.
 maven_version=3.9.11
 maven_sha512=bcfe4fe305c962ace56ac7b5fc7a08b87d5abd8b7e89027ab251069faebee516b0ded8961445d6d91ec1985dfe30f8153268843c89aa392733d1a3ec956c9978
 maven_tar="$root/apache-maven-${maven_version}-bin.tar.gz"
 env -i PATH=/usr/bin:/bin /usr/bin/curl --disable --location --proto '=https' --proto-redir '=https' \
   --fail --silent --show-error --retry 2 --max-time 180 --max-filesize 16000000 \
   "https://archive.apache.org/dist/maven/maven-3/${maven_version}/binaries/apache-maven-${maven_version}-bin.tar.gz" --output "$maven_tar"
 printf '%s  %s\n' "$maven_sha512" "$maven_tar" | sha512sum --check --status
 /usr/bin/tar -xzf "$maven_tar" -C usr/share
 mv "usr/share/apache-maven-${maven_version}" usr/share/maven
 test -s usr/share/maven/LICENSE
 test -s usr/share/maven/NOTICE
 test -x usr/share/maven/bin/mvn
 rm -f "$maven_tar"
 gradle_version=8.14.3
 gradle_sha256=bd71102213493060956ec229d946beee57158dbd89d0e62b91bca0fa2c5f3531
 gradle_zip="$root/gradle-${gradle_version}-bin.zip"
 env -i PATH=/usr/bin:/bin /usr/bin/curl --disable --location --proto '=https' --proto-redir '=https' --fail --silent --show-error \
   --retry 2 --max-time 180 --max-filesize 150000000 \
   "https://services.gradle.org/distributions/gradle-${gradle_version}-bin.zip" --output "$gradle_zip"
 printf '%s  %s\n' "$gradle_sha256" "$gradle_zip" | sha256sum --check --status
 /usr/bin/unzip -q "$gradle_zip" -d usr/share
 mv "usr/share/gradle-${gradle_version}" usr/share/gradle
 test -s usr/share/gradle/LICENSE
 test -s usr/share/gradle/NOTICE
 test -x usr/share/gradle/bin/gradle
 rm -f "$gradle_zip"
 printf '%s\n' '#!/bin/sh' 'export JAVA_HOME=/usr/lib/jvm/omni' 'export MAVEN_OPTS="-Duser.home=$HOME -Djansi.tmpdir=${OMNI_BUILD_DIR:-/tmp} -Dstyle.color=never -XX:ActiveProcessorCount=2 -XX:+UseSerialGC"' 'exec /usr/share/maven/bin/mvn "$@"' > usr/bin/mvn
 printf '%s\n' '#!/bin/sh' 'export JAVA_HOME=/usr/lib/jvm/omni' 'export GRADLE_USER_HOME="${OMNI_BUILD_DIR:-/tmp}/.gradle"' 'export JAVA_OPTS="-Duser.home=$HOME -XX:ActiveProcessorCount=2 -XX:+UseSerialGC"' 'export GRADLE_OPTS="-Dorg.gradle.daemon=false -Dorg.gradle.workers.max=2 -Dorg.gradle.vfs.watch=false -Dorg.gradle.jvmargs=\"-Xmx512m -XX:ActiveProcessorCount=2 -XX:+UseSerialGC\""' 'exec /usr/share/gradle/bin/gradle "$@"' > usr/bin/gradle
 chmod 755 usr/bin/mvn usr/bin/gradle
 printf '%s\n' '#!/bin/sh' 'exec /usr/bin/python3 -m pytest "$@"' > usr/bin/pytest
 chmod 755 usr/bin/pytest
 ln -s gcc usr/bin/cc
 ln -s g++ usr/bin/c++
 arch="$(gcc -dumpmachine)"
 cp -RL /usr/include usr/
 cp -RL /usr/lib/gcc usr/lib/
 cp -L --parents /usr/lib/"$arch"/{crt*.o,Scrt1.o,libc.so,libc_nonshared.a,libm.so,libm.so.6,libstdc++.so.6,libgcc_s.so.1} .
 # Debian-style split packages use a relative go/src symlink and absolute
 # paths in the libc/libm linker scripts. Preserve those aliases offline.
 cp -L --parents /usr/lib/"$arch"/lib{util,rt,pthread,dl}.a .
 # Native libraries extracted from JARs at runtime are invisible to
 # ldd on java itself. Jansi still requests the glibc compatibility
 # sonames, including libutil, after glibc merged them into libc.
 cp -L --parents /usr/lib/"$arch"/{libutil.so.1,librt.so.1,libpthread.so.0,libdl.so.2} .
 for lib in libutil.so.1 librt.so.1 libpthread.so.0 libdl.so.2; do
   test -s "usr/lib/$arch/$lib"
 done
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
 # The minimal image has no host compiler layout. Use the same Debian
 # sysroot as CP's fixed Rust checks, including when Cargo resolves rustc.
 test -d usr/lib/rustlib/"$(/usr/bin/rustc -vV | awk '/^host:/{print $2}')"/lib
 mkdir -p usr/lib/omni
 mv usr/bin/rustc usr/lib/omni/rustc
 cat >usr/bin/rustc <<'RUST'
#!/bin/sh
for arg do
 case "$arg" in --sysroot|--sysroot=*) exec /usr/lib/omni/rustc "$@";; esac
done
exec /usr/lib/omni/rustc --sysroot=/usr "$@"
RUST
 chmod 755 usr/bin/rustc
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
