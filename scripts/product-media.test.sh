#!/bin/bash
# Explicit lab, only on a dedicated VZ guest. No user-provided block devices.
set -euo pipefail
umask 077
[[ "$#" = 2 && "$2" = --disposable-volume && "$(id -u)" != 0 ]]
[[ "$(systemd-detect-virt)" = apple || "$(systemd-detect-virt)" = kvm || "$(systemd-detect-virt)" = qemu ]]
kit=$(realpath "$1")
test -x "$kit/bin/node"
base=$(mktemp -d)
mnt="$base/volume"
name="omni-lab-${base##*.}"
loop=
cleanup(){
  if mountpoint -q "$mnt"; then sudo -n umount "$mnt"; fi
  if [[ -e "/dev/mapper/$name" ]]; then sudo -n dmsetup remove "$name"; fi
  if [[ "$loop" && "$(sudo -n losetup -n -O BACK-FILE "$loop")" = "$base/media" ]]; then sudo -n losetup -d "$loop"; fi
  if ! mountpoint -q "$mnt"; then rm -rf "$base"; fi
}
mkdir "$mnt"
truncate -s 64M "$base/media"
loop=$(sudo -n losetup --find --show "$base/media")
[[ "$loop" =~ ^/dev/loop[0-9]+$ && ! -e "/dev/mapper/$name" ]]
trap cleanup EXIT
test "$(sudo -n losetup -n -O BACK-FILE "$loop")" = "$base/media"
sudo -n dmsetup create "$name" --table "0 131072 linear $loop 0"
dev="/dev/mapper/$name"
sudo -n mkfs.ext4 -q "$dev"
sudo -n mount -o nodev,nosuid,noexec "$dev" "$mnt"
sudo -n chown "$(id -u):$(id -g)" "$mnt"
cd "$kit"
probe(){
  ./bin/node --input-type=module - "$mnt/state.sqlite" "$1" <<'NODE'
import {openJournal} from './lib/node_modules/@omnioperator/product-store/dist/index.js'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const [file,action]=process.argv.slice(2);
if(action==='corrupt'){
 assert.equal(readFileSync(file).subarray(0,512).every(b=>b===0),true);
 assert.throws(()=>openJournal(file,'media'));
 console.log('permanent header loss, journal refused');
}else if(action==='error'){
 assert.throws(()=>readFileSync(file),{code:'EIO'});
 assert.throws(()=>openJournal(file,'media'));
 console.log('block read EIO, journal refused');
}else{
 const db=openJournal(file,'media');
 try{
  if(action==='seed')db.command('issued',{},()=>{db.put('intent','one',{state:'review'});db.event({kind:'pending',subject:'one',revision:1});return 1});
  assert.deepEqual(db.get('intent','one'),{state:'review'});
  assert.equal(db.cursor(),1);
  assert.equal(db.command('issued',{},()=>{throw Error('replayed')}),1);
  db.checkpoint();
  console.log(action,db.generation);
 }finally{db.close()}
}
NODE
}
probe seed
sync -f "$mnt"
# Replace exactly the first data block of the database with a read error.
start=$(filefrag -b512 -e "$mnt/state.sqlite" | awk '$1=="0:" {split($4,s,".");print s[1];exit}')
[[ "$start" =~ ^[1-9][0-9]*$ && "$start" -lt 131064 ]]
sectors=$(( $(stat -f -c %S "$mnt") / 512 ))
end=$(( start + sectors ))
sudo -n dmsetup suspend "$name"
printf '0 %d linear %s 0\n%d %d error\n%d %d linear %s %d\n' "$start" "$loop" "$start" "$sectors" "$end" "$((131072-end))" "$loop" "$end" | sudo -n dmsetup load "$name"
sudo -n dmsetup resume "$name"
python3 - "$mnt/state.sqlite" <<'DROP'
import os,sys
with open(sys.argv[1],'rb') as f: os.posix_fadvise(f.fileno(),0,0,os.POSIX_FADV_DONTNEED)
DROP
probe error
sudo -n dmsetup suspend "$name"
sudo -n dmsetup load "$name" --table "0 131072 linear $loop 0"
sudo -n dmsetup resume "$name"
sudo -n umount "$mnt"
sudo -n mount -o nodev,nosuid,noexec "$dev" "$mnt"
probe reopen
probe again
# With all SQLite writers closed, preserve a cold recovery copy outside
# the disposable volume. Never overwrite the damaged database.
test ! -s "$mnt/state.sqlite-wal"
cp "$mnt/state.sqlite" "$base/cold"
sha256sum "$base/cold" > "$base/check"
test -f "$mnt/state.sqlite" && test ! -L "$mnt/state.sqlite"
python3 - "$mnt/state.sqlite" <<'DAMAGE'
import os,sys
fd=os.open(sys.argv[1],os.O_RDWR|os.O_NOFOLLOW)
assert os.fstat(fd).st_nlink==1 and os.pread(fd,16,0)==b'SQLite format 3\0'
assert os.pwrite(fd,bytes(512),0)==512
os.fsync(fd)
os.close(fd)
DAMAGE
sudo -n umount "$mnt"
sudo -n mount -o nodev,nosuid,noexec "$dev" "$mnt"
probe corrupt
sha256sum --check "$base/check"
mkdir "$base/recovered"
cp "$base/cold" "$base/recovered/state.sqlite"
probe_from_recovery(){
  local mnt="$base/recovered"
  probe "$1"
}
probe_from_recovery restored
probe_from_recovery restored-again
probe corrupt
