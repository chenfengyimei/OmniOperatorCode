// The source builder and a packaged VZ environment use the same definition
// of guest code. Guest-supplied names are only compared as keys.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export function guestFile(key) {
  return (
    key.startsWith('lib/node_modules/') &&
    !key.startsWith('lib/node_modules/@omnioperator/omnicode/dist/web/') &&
    !/\.d\.[cm]?ts$/.test(key)
  );
}

function verified(dir, pins, name) {
  const path = join(dir, name);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path);
  const bytes = readFileSync(path);
  const sha = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha, pins['environment/' + name]);
  return { path, bytes, sha };
}

// Only the immutable archive next to this installed helper can be deployed.
// Read the much smaller pinned manifest first to avoid loading the archive at
// every launch. A Node upgrade needs separate pairing, never reuse its grant.
export function installedGuest(dir, pins, current, executable) {
  const copy = verified(dir, pins, 'linux-manifest.json');
  const target = JSON.parse(copy.bytes);
  assert.equal(target.name, 'omnicode');
  assert.equal(target.platform, 'linux-arm64');
  assert.equal(target.node, process.versions.node);
  assert.equal(target.files['bin/node'], executable);
  const wanted = Object.keys(target.files).filter(guestFile);
  assert(wanted.length > 0 && wanted.every((k) => /^[a-f0-9]{64}$/.test(target.files[k])));
  if (
    wanted.length === Object.keys(current).filter(guestFile).length &&
    wanted.every((k) => Object.hasOwn(current, k) && current[k] === target.files[k])
  )
    return;
  const archive = verified(dir, pins, 'linux.tar.gz');
  return { archive: archive.path, sha: archive.sha, manifestSha256: copy.sha };
}

// Only immutable archive pins cross the shell boundary. Keep the original
// installation independent: it starts and verifies every versioned Worker.
export function guestUpgradeScript(sha, digest, executable) {
  for (const pin of [sha, digest, executable]) assert(typeof pin === 'string' && /^[a-f0-9]{64}$/.test(pin));
  return `
set -euo pipefail
umask 077
cd "$HOME"
kit="$HOME/omnicode-v2-${digest}"
runtime="$HOME/.omni-node-${executable}"
verify_kit() (
  test "$(realpath -- "$1")" = "$1"
  cd "$1"
  "$HOME/omnicode-v2/bin/node" --input-type=module - "$2" <<'CHECK'
import { lstatSync,readFileSync,realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const fresh=process.argv[2]==='staged';
function read(name,sha) {
  const file=resolve(name);
  assert(file.startsWith(process.cwd()+'/') && realpathSync(file)===file);
  const st=lstatSync(file);
  assert(st.isFile() && st.uid===process.getuid() && !(st.mode & 0o077));
  if(fresh || name!=='bin/node') assert.equal(st.nlink,1);
  if(name==='bin/node') assert(st.mode & 0o100);
  const bytes=readFileSync(file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),sha);
  return bytes;
}
const m=JSON.parse(read('manifest.json','${digest}'));
assert.equal(m.name,'omnicode');
assert.equal(m.platform,'linux-'+process.arch);
assert.equal(m.node,process.versions.node);
assert.equal(m.files['bin/node'],'${executable}');
for(const [name,sha] of Object.entries(m.files)) read(name,sha);
CHECK
)
if [[ ! -e "$kit" && ! -L "$kit" ]]; then
  stage="$(mktemp -d "$HOME/.kit-XXXXXXXX")"
  trap 'rm -rf -- "$stage"' EXIT
  cat > "$stage/kit.tgz"
  (cd "$stage" && echo '${sha}  kit.tgz' | sha256sum --check --status)
  mkdir "$stage/kit"
  tar -xzf "$stage/kit.tgz" -C "$stage/kit" --no-same-owner --no-same-permissions
  verify_kit "$stage/kit" staged
  # Deduplicate only a fully verified, private binary. No links to the
  # original executable, project state, scripts or pairing files.
  node="$stage/kit/bin/node"
  chmod 500 "$node"
  if ! ln -T -- "$node" "$runtime" 2>/dev/null; then
    test -f "$runtime" && test ! -L "$runtime" || exit 3
    test -O "$runtime"
    test "$(stat -c %a -- "$runtime")" = 500
    test "$(sha256sum < "$runtime" | cut -d ' ' -f1)" = '${executable}'
    ln -T -- "$runtime" "$stage/shared-node"
    mv -T -- "$stage/shared-node" "$node"
  fi
  # A concurrent installation can win. Never replace its version.
  mv -Tn -- "$stage/kit" "$kit"
else
  cat >/dev/null
fi
verify_kit "$kit" published
`;
}
