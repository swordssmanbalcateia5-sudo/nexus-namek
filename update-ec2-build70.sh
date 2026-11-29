#!/usr/bin/env bash
set -euo pipefail
STAGE=$(cd -- "$(dirname -- "$0")" && pwd)
cd "$STAGE/aws"
test "$(node -p "process.versions.node.split('.')[0]")" = 24
test "$(node -p "require('./package.json').version")" = 70.0.0
git -C "$STAGE" diff --quiet HEAD -- aws/

echo 'Validando a Build 70 com o jogo ainda rodando · recuperação HTTP de 20 min…'
env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 NODE_OPTIONS=--max-old-space-size=128 ALCA_TEST_RECOVERY_MINUTES=20 \
  timeout --kill-after=10s 4m node --test --test-isolation=none \
    --test-concurrency=1 --test-timeout=60000 tests/*.test.mjs 2>&1 |
  tee "$STAGE/testes.log"

sudo bash -s -- "$STAGE" <<'ADMIN'
set -euo pipefail
umask 077
APP=/opt/alca-rng
SERVICE=alca-rng
STAGE=$1
URL=http://127.0.0.1:4173

test "$(systemctl show "$SERVICE" -p WorkingDirectory --value)" = "$APP"
test -f "$APP/.env"
systemctl is-active --quiet "$SERVICE"
PID=$(systemctl show "$SERVICE" -p MainPID --value)
test "$PID" -gt 0
NODE=$(readlink -f "/proc/$PID/exe")
test "$("$NODE" -p "process.versions.node.split('.')[0]")" = 24
DB=$(cd "$APP" && env -i "$NODE" --env-file="$APP/.env" - "$PID" <<'JS'
const {readFileSync,readdirSync,readlinkSync,realpathSync}=require('node:fs');
const pid=process.argv[2];
const proc='/proc/'+pid;
const inherited=readFileSync(proc+'/environ','utf8').split('\0')
  .find(entry=>entry.startsWith('ALCA_DB='));
const path=realpathSync((inherited?inherited.slice(8):process.env.ALCA_DB)||'data/alca.sqlite');
const open=readdirSync(proc+'/fd').some(fd=>{
  try{return readlinkSync(proc+'/fd/'+fd)===path;}catch{return false;}
});
if(!open)throw Error('O caminho do SQLite não coincide com o arquivo aberto pelo serviço.');
console.log(path);
JS
)
test -f "$DB"
case "$DB" in "$APP/public/"*|"$APP/server/"*) exit 1;; esac
OLD=$(curl -fsS --max-time 8 "$URL/api/health" | python3 -c '
import json,sys
x=json.load(sys.stdin)
assert x["ok"] is True and x["build"] in ("nexus-namek-68","nexus-namek-69"), x
print(x["build"])')
install -d -m 0700 /var/backups/alca-rng
BACKUP=$(mktemp -d /var/backups/alca-rng/pre-70.XXXXXX)
printf '%s\n' "$DB" > "$BACKUP/db-path"
printf '%s\n' "$OLD" > "$BACKUP/build-anterior"
git -c safe.directory="$STAGE" -C "$STAGE" ls-files -- aws/public aws/server aws/package.json |
while IFS= read -r tracked; do
  relative=${tracked#aws/}
  dest=$APP/$relative
  test -f "$STAGE/$tracked" && test ! -L "$STAGE/$tracked"
  case "$(realpath -m -- "$(dirname -- "$dest")")/" in "$APP/"*) ;; *) exit 1;; esac
  if ! cmp -s -- "$STAGE/$tracked" "$dest" || [ -L "$dest" ]; then
    printf '%s\n' "$relative"
  fi
done > "$BACKUP/arquivos"
test -s "$BACKUP/arquivos"

cat > "$BACKUP/rollback.sh" <<'ROLLBACK'
#!/usr/bin/env bash
set -euo pipefail
umask 077
BACKUP=$(cd -- "$(dirname -- "$0")" && pwd)
APP=/opt/alca-rng
test -f "$BACKUP/.pronto"
DB=$(cat "$BACKUP/db-path")
OLD=$(cat "$BACKUP/build-anterior")
SAVED=$(mktemp -d "$BACKUP/estado-substituido.XXXXXX")
systemctl stop alca-rng
while IFS= read -r path; do
  if [ -e "$BACKUP/code/$path" ] || [ -L "$BACKUP/code/$path" ]; then
    cp -a --remove-destination -- "$BACKUP/code/$path" "$APP/$path"
  else
    rm -f -- "$APP/$path"
  fi
done < "$BACKUP/arquivos"
for file in "$DB" "$DB-wal" "$DB-shm" "$DB-journal"; do
  if [ -e "$file" ]; then mv -- "$file" "$SAVED/"; fi
done
cp -a -- "$BACKUP/alca.sqlite" "$DB"
systemctl start alca-rng
curl -fsS --retry 10 --retry-connrefused --max-time 5 http://127.0.0.1:4173/api/health |
  python3 -c 'import json,sys; x=json.load(sys.stdin); assert x["ok"] and x["build"]==sys.argv[1],x; print(x)' "$OLD"
ROLLBACK
chmod 0700 "$BACKUP/rollback.sh"
echo "Backup e rollback: $BACKUP"

CHANGING=0
on_exit(){
  local status=$?
  if [ "$status" -ne 0 ]; then
    if [ "$CHANGING" -eq 1 ]; then
      bash "$BACKUP/rollback.sh" || echo "Rollback incompleto. Veja $BACKUP." >&2
    else
      systemctl start "$SERVICE" || echo 'Confira o serviço alca-rng.' >&2
    fi
  fi
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
systemctl stop "$SERVICE"
while IFS= read -r path; do
  if [ -e "$APP/$path" ] || [ -L "$APP/$path" ]; then
    mkdir -p -- "$BACKUP/code/$(dirname -- "$path")"
    cp -a -- "$APP/$path" "$BACKUP/code/$path"
  fi
done < "$BACKUP/arquivos"
python3 - "$DB" "$BACKUP/alca.sqlite" <<'PY'
import sqlite3, sys
from pathlib import Path
source, target = sys.argv[1:]
with sqlite3.connect(Path(source).as_uri()+'?mode=ro', uri=True) as src:
    with sqlite3.connect(target) as dst:
        src.backup(dst)
        if dst.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise SystemExit('A verificação do backup SQLite falhou.')
PY
chown --reference="$DB" "$BACKUP/alca.sqlite"
chmod --reference="$DB" "$BACKUP/alca.sqlite"
touch "$BACKUP/.pronto"
CHANGING=1

while IFS= read -r path; do
  dest=$APP/$path
  mkdir -p -- "$(dirname -- "$dest")"
  temp=$(mktemp -- "$dest.update.XXXXXX")
  install -m 0644 -- "$STAGE/aws/$path" "$temp"
  mv -fT -- "$temp" "$dest"
done < "$BACKUP/arquivos"
systemctl start "$SERVICE"
curl -fsS --retry 10 --retry-connrefused --max-time 5 "$URL/api/health" |
  python3 -c 'import json,sys; x=json.load(sys.stdin); assert x["ok"] and x["build"]=="nexus-namek-70",x; print(x)'
curl -fsS --max-time 10 "$URL/api/discoveries" >/dev/null
trap - EXIT HUP INT TERM
echo "Build 70 ativa. Arquivos aplicados: $(wc -l < "$BACKUP/arquivos")."
echo "Rollback: sudo bash $BACKUP/rollback.sh"
ADMIN
