#!/usr/bin/env bash
# Atualiza o Alca RNG na EC2 sem tirar o jogo do ar.
#
#   sudo bash atualizar.sh <commit, tag ou branch do GitHub> [--testar]
#   sudo bash atualizar.sh --pasta /caminho/da/pasta/aws [--testar]
#   sudo bash atualizar.sh --voltar
#
# Cada build fica em /opt/alca-rng/releases/<nome>, e /opt/alca-rng/current aponta para a ativa.
# Tudo o que é demorado acontece com o jogo no ar:
#   1. baixa e prepara a nova release;
#   2. (opcional) roda os testes;
#   3. faz o backup do SQLite pela API de backup, que funciona com o servidor rodando;
#   4. sobe a nova release numa porta de teste, com uma cópia do banco, e confere o /api/health.
# Só então troca o link current e reinicia o serviço. O Node volta em 1 a 3 s, e o Caddy
# (lb_try_duration no Caddyfile) segura as requisições nesse intervalo. Se a nova build não
# responder, o script volta sozinho para a release anterior e, se preciso, restaura o banco.
set -euo pipefail

APP=${ALCA_APP:-/opt/alca-rng}
SERVICE=${ALCA_SERVICE:-alca-rng}
REPO=${ALCA_REPO:-swordssmanbalcateia5-sudo/nexus-namek}
LOCAL_URL=${ALCA_LOCAL_URL:-http://127.0.0.1:4173}
TEST_PORT=${ALCA_TEST_PORT:-4199}
BACKUPS=${ALCA_BACKUPS:-/var/backups/alca-rng}
KEEP=${ALCA_KEEP_RELEASES:-5}
DROPIN=/etc/systemd/system/$SERVICE.service.d/releases.conf

die(){ echo "Erro: $*" >&2; exit 1; }
say(){ echo "· $*"; }

if (( EUID != 0 )); then exec sudo -- bash "$0" "$@"; fi

REF= SOURCE_DIR= RUN_TESTS=0 ROLLBACK=0
while (( $# )); do
  case $1 in
    --pasta) SOURCE_DIR=${2:?Informe a pasta aws/ depois de --pasta}; shift 2 ;;
    --testar) RUN_TESTS=1; shift ;;
    --voltar) ROLLBACK=1; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    -*) die "opção desconhecida: $1" ;;
    *) REF=$1; shift ;;
  esac
done
(( ROLLBACK )) || [[ -n $REF || -n $SOURCE_DIR ]] || die "informe o commit, a tag ou --pasta. Veja --help."

exec 9>/run/lock/alca-rng-update.lock
flock -n 9 || die "outra atualização está em andamento."

build_of(){ # build que o servidor informa em /api/health
  curl -fsS --max-time 5 "$1/api/health" |
    python3 -c 'import json,sys; x=json.load(sys.stdin); assert x.get("ok") is True,x; print(x["build"])'
}
wait_build(){ # espera o /api/health responder com a build esperada (até ~60 s)
  local url=$1 wanted=$2 i
  for (( i=0; i<120; i++ )); do
    [[ $(build_of "$url" 2>/dev/null || true) == "$wanted" ]] && return 0
    sleep 0.5
  done
  return 1
}
release_build(){ # build gravada no index.html da release
  grep -o 'name="nexus-build" content="[^"]*"' "$1/public/index.html" 2>/dev/null | sed 's/.*content="//;s/"$//' || true
}

systemctl is-active --quiet "$SERVICE" || die "o serviço $SERVICE não está ativo."
PID=$(systemctl show "$SERVICE" -p MainPID --value)
[[ $PID -gt 0 ]] || die "não encontrei o processo do $SERVICE."
NODE=$(readlink -f "/proc/$PID/exe")
SVC_USER=$(systemctl show "$SERVICE" -p User --value); SVC_USER=${SVC_USER:-alca}
SVC_GROUP=$(systemctl show "$SERVICE" -p Group --value); SVC_GROUP=${SVC_GROUP:-$SVC_USER}
[[ -f $APP/.env ]] || die "não encontrei $APP/.env."
OLD_BUILD=$(build_of "$LOCAL_URL") || die "o /api/health de produção não respondeu."
say "Produção atual: $OLD_BUILD"

# O banco precisa ter caminho absoluto: com as releases, a pasta de trabalho do serviço muda a cada
# build, e um caminho relativo (o padrão ./data/alca.sqlite) apontaria para um banco novo e vazio.
DB_SETTING=$( (grep -E '^[[:space:]]*(export[[:space:]]+)?ALCA_DB=' "$APP/.env" || true) | tail -n 1 |
  sed -E 's/^[[:space:]]*(export[[:space:]]+)?ALCA_DB=//;s/[[:space:]]+#.*$//;s/^["'\'']//;s/["'\'']$//')
[[ $DB_SETTING == /* ]] ||
  die "defina ALCA_DB com caminho absoluto (ex.: /var/lib/alca-rng/alca.sqlite) em $APP/.env e reinicie o serviço antes."
DB=$(realpath -e -- "$DB_SETTING") || die "o banco $DB_SETTING não existe."
# Confere que é este o arquivo que o processo em produção abriu.
found=0
for fd in /proc/"$PID"/fd/*; do
  [[ $(readlink -f -- "$fd" 2>/dev/null || true) == "$DB" ]] && { found=1; break; }
done
(( found )) || die "o serviço não está usando $DB. Reinicie o serviço com o .env atual e tente de novo."
say "Banco: $DB"

move_db_aside(){ # tira o banco e os arquivos -wal/-shm do lugar, com o serviço parado
  local aside
  aside=$BACKUPS/substituido-$(date +%Y%m%d%H%M%S)
  install -d -m 0700 "$aside"
  for file in "$DB" "$DB-wal" "$DB-shm"; do
    [[ -e $file ]] && mv -- "$file" "$aside/"
  done
  echo "$aside"
}
restore_db(){ # restaura o backup $1 com o serviço parado
  local aside
  aside=$(move_db_aside)
  cp -a -- "$1" "$DB"
  chown "$SVC_USER:$SVC_GROUP" "$DB"
  chmod 0600 "$DB"
  say "Banco restaurado de $1 (o anterior ficou em $aside)."
}
point_current(){ # aponta current para $1 de forma atômica
  ln -sfn -- "$1" "$APP/.current.new"
  mv -fT -- "$APP/.current.new" "$APP/current"
}

if (( ROLLBACK )); then
  [[ -L $APP/previous ]] || die "não há release anterior registrada em $APP/previous."
  PREVIOUS=$(readlink -f "$APP/previous"); CURRENT=$(readlink -f "$APP/current")
  WANTED=$(release_build "$PREVIOUS")
  [[ -n $WANTED ]] || die "não encontrei a build de $PREVIOUS."
  trap '' HUP INT
  say "Voltando para $WANTED ($PREVIOUS)"
  point_current "$PREVIOUS"
  systemctl restart "$SERVICE"
  wait_build "$LOCAL_URL" "$WANTED" ||
    die "a release anterior não respondeu. Se a build desfeita migrou o banco, restaure o backup dela em $BACKUPS com o serviço parado (mova antes $DB, $DB-wal e $DB-shm)."
  ln -sfn -- "$CURRENT" "$APP/previous"
  say "Ativa: $WANTED. Se a build desfeita migrou o banco, restaure o backup dela em $BACKUPS."
  exit 0
fi

# Espaço: uma release ocupa ~100 MB, e o backup tem o tamanho do banco. Pede o dobro de folga.
need_kb=$(( 2 * ( $(du -sk "$APP/current/" 2>/dev/null | cut -f1 || echo 120000) + $(du -sk "$DB" | cut -f1) ) ))
for dir in "$APP" "$(dirname -- "$BACKUPS")"; do
  free_kb=$(df -Pk "$dir" | awk 'NR==2{print $4}')
  (( free_kb > need_kb )) || die "pouco espaço em $dir ($((free_kb/1024)) MB livres, precisa de $((need_kb/1024)) MB)."
done
build_of "http://127.0.0.1:$TEST_PORT" >/dev/null 2>&1 &&
  die "a porta de ensaio $TEST_PORT já está em uso (talvez um ensaio anterior). Encerre esse processo."

WORK=$(mktemp -d /tmp/alca-rng-update.XXXXXX)
chmod 0711 "$WORK" # o ensaio roda como o usuário do serviço
TEST_PID= NEW= LEGACY=
cleanup(){
  if [[ -n $TEST_PID ]]; then kill "$TEST_PID" 2>/dev/null || true; fi
  rm -rf -- "$WORK"
  if [[ -n $NEW ]]; then rm -rf -- "$NEW.parcial"; fi
  if [[ -n $LEGACY ]]; then rm -rf -- "$LEGACY.parcial"; fi
  return 0
}
trap cleanup EXIT

# 1. Prepara a nova release.
if [[ -n $SOURCE_DIR ]]; then
  SRC=$(realpath -e -- "$SOURCE_DIR")
  LABEL=local
else
  say "Baixando $REPO@$REF"
  curl -fsSL --retry 3 --connect-timeout 10 --max-time 300 \
    "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$WORK/codigo.tgz"
  mkdir "$WORK/codigo"
  tar -xzf "$WORK/codigo.tgz" -C "$WORK/codigo" --strip-components=1
  SRC=$WORK/codigo/aws
  LABEL=${REF:0:12}
fi
LABEL=${LABEL//[^A-Za-z0-9._-]/-}
[[ -f $SRC/server/index.js && -f $SRC/public/index.html ]] || die "$SRC não parece a pasta aws/ do jogo."
NEW_BUILD=$(release_build "$SRC")
[[ -n $NEW_BUILD ]] || die "não encontrei a build em public/index.html."
NEW=$APP/releases/$NEW_BUILD-$LABEL-$(date +%Y%m%d%H%M%S)
say "Preparando $NEW_BUILD em $NEW"
install -d -m 0755 "$APP/releases"
mkdir -- "$NEW.parcial"
for part in public private server deploy package.json; do
  if [[ -e $SRC/$part ]]; then cp -a -- "$SRC/$part" "$NEW.parcial/"; fi
done
chown -R "root:$SVC_GROUP" "$NEW.parcial"
chmod -R u=rwX,g=rX,o= "$NEW.parcial"
mv -T -- "$NEW.parcial" "$NEW"

# 2. Testes (opcional). Rodam numa cópia temporária, com pouca memória, sem tocar na produção.
if (( RUN_TESTS )); then
  [[ -d $SRC/tests ]] || die "a pasta $SRC não tem tests/."
  say "Rodando os testes (o jogo continua no ar)"
  cp -a -- "$SRC" "$WORK/testes"
  (cd "$WORK/testes" && NODE_OPTIONS=--max-old-space-size=256 "$NODE" --test tests/*.test.mjs) ||
    die "os testes falharam; nada foi trocado."
fi

# 3. Backup do banco com o servidor rodando (API de backup do SQLite).
BACKUP=$BACKUPS/$(basename -- "$NEW")
install -d -m 0700 "$BACKUP"
say "Backup do banco em $BACKUP/alca.sqlite"
python3 - "$DB" "$BACKUP/alca.sqlite" <<'PY'
import sqlite3, sys
from pathlib import Path
with sqlite3.connect(Path(sys.argv[1]).as_uri()+'?mode=ro', uri=True) as source:
    with sqlite3.connect(sys.argv[2]) as target:
        source.backup(target)
        if target.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]:
            raise SystemExit('A verificação do backup SQLite falhou.')
PY
printf '%s\n' "$DB" > "$BACKUP/db-path"
printf '%s\n' "$OLD_BUILD" > "$BACKUP/build-anterior"

# 4. Sobe a nova release numa porta de teste, com uma cópia do banco, como o usuário do serviço.
#    Isso confere permissões, imports e migrações do banco antes de mexer na produção.
install -d -m 0700 -o "$SVC_USER" -g "$SVC_GROUP" "$WORK/ensaio"
install -m 0600 -o "$SVC_USER" -g "$SVC_GROUP" "$BACKUP/alca.sqlite" "$WORK/ensaio/alca.sqlite"
say "Ensaio de $NEW_BUILD na porta $TEST_PORT"
# Variáveis do ambiente têm prioridade sobre o --env-file: o ensaio usa outra porta e outro banco,
# sem avisos no Discord, e com memória limitada para não disputar com a produção na t4g.micro.
(cd / && exec runuser -u "$SVC_USER" -- env ALCA_PORT="$TEST_PORT" ALCA_HOST=127.0.0.1 \
  ALCA_DB="$WORK/ensaio/alca.sqlite" ALCA_DISCORD_RARE_WEBHOOK= ALCA_DISCORD_RARE_ROLE_ID= \
  "$NODE" --max-old-space-size=192 --env-file="$APP/.env" "$NEW/server/index.js") > "$WORK/ensaio.log" 2>&1 &
TEST_PID=$!
if ! wait_build "http://127.0.0.1:$TEST_PORT" "$NEW_BUILD"; then
  cat "$WORK/ensaio.log" >&2
  die "a nova build não respondeu no ensaio; nada foi trocado."
fi
kill "$TEST_PID" 2>/dev/null || true
wait "$TEST_PID" 2>/dev/null || true
TEST_PID=

# Daqui em diante, uma queda do SSH ou Ctrl+C não interrompe a troca pela metade.
trap '' HUP INT

# 5. Primeira vez: a instalação antiga tem o código direto em $APP. Ela vira a release anterior,
#    e o serviço passa a rodar de $APP/current (por um drop-in do systemd).
FIRST_RUN=0
if [[ ! -L $APP/current ]]; then
  FIRST_RUN=1
  LEGACY=$APP/releases/$OLD_BUILD-instalacao-original
  say "Primeira atualização com releases: copiando a instalação atual para $LEGACY"
  rm -rf -- "$LEGACY.parcial"
  mkdir -- "$LEGACY.parcial"
  for part in public private server deploy package.json; do
    if [[ -e $APP/$part ]]; then cp -a -- "$APP/$part" "$LEGACY.parcial/"; fi
  done
  mv -T -- "$LEGACY.parcial" "$LEGACY"
  point_current "$LEGACY"
  install -d "$(dirname -- "$DROPIN")"
  cat > "$DROPIN" <<EOF
[Service]
WorkingDirectory=$APP/current
ExecStart=
ExecStart=$NODE --env-file=$APP/.env $APP/current/server/index.js
TimeoutStopSec=20
EOF
  systemctl daemon-reload
fi

# 6. Troca: só aqui o serviço reinicia.
PREVIOUS=$(readlink -f "$APP/current")
say "Ativando $NEW_BUILD"
point_current "$NEW"
systemctl restart "$SERVICE"
if ! wait_build "$LOCAL_URL" "$NEW_BUILD"; then
  echo "A nova build não respondeu em produção. Voltando para $OLD_BUILD." >&2
  journalctl -u "$SERVICE" -n 30 --no-pager >&2 || true
  point_current "$PREVIOUS"
  systemctl restart "$SERVICE"
  if ! wait_build "$LOCAL_URL" "$OLD_BUILD"; then
    # A build anterior pode não aceitar um banco já migrado pela nova: restaura o backup.
    echo "A build anterior também não respondeu. Restaurando o banco de antes da atualização." >&2
    systemctl stop "$SERVICE"
    restore_db "$BACKUP/alca.sqlite"
    if (( FIRST_RUN )); then
      # Volta à instalação original, sem o layout de releases.
      rm -f -- "$DROPIN" "$APP/current"
      systemctl daemon-reload
    fi
    systemctl start "$SERVICE"
    wait_build "$LOCAL_URL" "$OLD_BUILD" ||
      die "o serviço não voltou. Veja: journalctl -u $SERVICE"
  fi
  die "a atualização foi desfeita; produção continua em $OLD_BUILD."
fi
ln -sfn -- "$PREVIOUS" "$APP/previous"
trap - HUP INT

# 7. Mantém as últimas $KEEP releases e backups (nunca a ativa nem a anterior).
ACTIVE=$(readlink -f "$APP/current"); BEFORE=$(readlink -f "$APP/previous")
while IFS= read -r dir; do
  real=$(readlink -f -- "$dir")
  [[ $real == "$ACTIVE" || $real == "$BEFORE" ]] && continue
  rm -rf -- "$real"
done < <(ls -1dt "$APP"/releases/*/ 2>/dev/null | sed 's:/$::' | tail -n +"$((KEEP+1))")
while IFS= read -r dir; do
  rm -rf -- "$dir"
done < <(ls -1dt "$BACKUPS"/*/ 2>/dev/null | sed 's:/$::' | grep -v '/substituido-' | tail -n +"$((KEEP+1))")

say "Ativa: $NEW_BUILD. Para voltar: sudo bash $APP/current/deploy/atualizar.sh --voltar"
say "Backup do banco: $BACKUP/alca.sqlite"
say "Para restaurar esse backup: pare o serviço, mova $DB, $DB-wal e $DB-shm para outra pasta e copie o backup no lugar."
