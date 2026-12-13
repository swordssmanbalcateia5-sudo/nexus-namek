#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

repo=https://github.com/swordssmanbalcateia5-sudo/nexus-namek.git
branch=sprites-navegador-dez12
install_root=/opt/alca-rng
api=http://127.0.0.1:4173/api/health
old=nexus-namek-98
new=nexus-namek-99

fail() { printf '%s\n' "$*" >&2; exit 1; }
for cmd in git curl python3 node sudo; do
  command -v "$cmd" >/dev/null || fail "Comando necessário: $cmd"
done
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
build() {
  curl -fsS --max-time 4 "$api" | python3 -c 'import json,sys; print(json.load(sys.stdin)["build"])'
}

working=$(systemctl show alca-rng.service -p WorkingDirectory --value)
case "$working" in
  "$install_root"|"$install_root/current"|"$install_root/releases/"*) ;;
  *) fail "Diretório inesperado do serviço alca-rng: $working" ;;
esac
sudo -n -- python3 -c 'pass' ||
  fail "A conta ubuntu não tem autorização não interativa para este instalador. Nenhum arquivo foi alterado."
install_dir=$(sudo -n -- realpath -e -- "$working") || fail "Diretório ativo indisponível: $working"
sudo -n -- test -f "$install_dir/public/game.js" && sudo -n -- test -f "$install_dir/server/index.js" ||
  fail "Arquivos do jogo ausentes no diretório ativo: $install_dir"
printf 'Diretório ativo: %s\n' "$install_dir"
current=$(build) || fail "A API local não respondeu em $api."
if [[ "$current" = "$new" ]] && sudo -n -- test -f "$install_dir/public/.sprites-dez12"; then
  printf 'Este lote de sprites já está instalado na %s.\n' "$new"
  exit
fi
[[ "$current" = "$old" ]] || fail "Servidor está na $current. Este pacote foi validado para atualizar a $old."

printf 'Baixando o lote de sprites do GitHub...\n'
git clone -q --depth=1 --single-branch --filter=blob:none --sparse --branch "$branch" "$repo" "$stage/repo"
git -C "$stage/repo" sparse-checkout set sprite-packs
pack="$stage/repo/sprite-packs"
for archive in Alca-RNG-Sprites-Navegador.zip Naruto-Kurumi-Base-Shiny-v5.zip; do
  cat "$pack/parts/$archive.part-"* > "$stage/$archive"
done
(cd "$stage" && sha256sum -c <<'SUMS'
5ebc480142ce7c059344d9d08306ff8eaedff5a8bf384c7462fe4a7f9a86ac7c  Alca-RNG-Sprites-Navegador.zip
3f43e648d3c99ae4995a5931e0e2c929baa33a1d3e4d1cc38f32266c72eeb508  Naruto-Kurumi-Base-Shiny-v5.zip
SUMS
)
(cd "$pack" && sha256sum -c <<'SUMS'
4a2ee4871f9d95a8db26de3e23bf959295353ef71ac6102a2f90994555d25135  mapeamento.json
SUMS
)

sudo -n -- python3 - "$stage" "$pack" "$install_dir" "$old" "$new" <<'PY'
import json, re, sys
from contextlib import ExitStack
from pathlib import Path
from zipfile import ZipFile

stage, pack, root = map(Path, sys.argv[1:4])
old, new = sys.argv[4:]
output = stage / 'final'
catalog = (root / 'public/game.js').read_text()
data = json.loads((pack / 'mapeamento.json').read_text())
manifest = []
ignored = data['ignorados'].copy()
probe = None

def write(relative, content):
    target = root / relative
    if not target.is_file() or target.is_symlink() or target.resolve() != target:
        raise SystemExit('Destino inválido: ' + relative)
    out = output / relative
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(content)
    manifest.append(relative)

with ExitStack() as stack:
    archives = {}
    for filename in ['Alca-RNG-Sprites-Navegador.zip','Naruto-Kurumi-Base-Shiny-v5.zip']:
        z = stack.enter_context(ZipFile(stage / filename))
        if z.testzip():
            raise SystemExit('ZIP inválido: ' + filename)
        archives[filename] = z
    for slug, pair in data['pares'].items():
        if not re.fullmatch(r'ap-[a-z0-9-]+',slug):
            raise SystemExit('Nome de sprite inválido')
        if not re.search('"' + re.escape(pair['id']) + r'"\s*,\s*"' + re.escape(pair['name']) + r'"\s*,\s*' + str(pair['tier']) + r'\s*,', catalog):
            ignored.append(pair['name'] + ' (catálogo local diferente)')
            continue
        paths = [root / 'public/art' / (slug + suffix + '.png') for suffix in ('','-shiny')]
        if any(not target.is_file() or target.resolve() != target for target in paths):
            ignored.append(pair['name'] + ' (par de imagens ausente)')
            continue
        if probe is None:
            probe = slug
        z = archives[pair['zip']]
        for variant, suffix in [('base',''),('shiny','-shiny')]:
            png = z.read(pair[variant])
            if not png.startswith(b'\x89PNG\r\n\x1a\n'):
                raise SystemExit('Imagem inválida: ' + pair[variant])
            write(f'public/art/{slug}{suffix}.png',png)

if probe is None:
    raise SystemExit('Nenhum par de sprites compatível com este deploy.')
(stage / 'probe').write_text(probe + '\n')
count = len(manifest)//2
for relative in ('public/index.html','public/sw.js','public/_worker.js'):
    body = (root / relative).read_text()
    if body.count(old) != 1 or new in body:
        raise SystemExit('Versão inesperada: ' + relative)
    write(relative,body.replace(old,new).encode())
(stage / 'manifest').write_text('\n'.join(manifest)+'\n')
print(f'{count} pares preparados. Sem correspondência exata: {", ".join(ignored)}.')
PY
sudo -n -- chown -R "$(id -u):$(id -g)" "$stage/final" "$stage/manifest" "$stage/probe"
node --check "$stage/final/public/_worker.js"
node --check "$stage/final/public/sw.js"

[[ "$(sudo -n -- realpath -e -- "$working")" = "$install_dir" && "$(build)" = "$old" ]] ||
  fail "O deploy ativo mudou durante a preparação. Execute novamente."
backup=$(sudo -n -- mktemp -d /var/backups/alca-sprites.XXXXXX)
while IFS= read -r rel; do
  sudo -n -- install -d "$backup/$(dirname "$rel")"
  sudo -n -- cp -p -- "$install_dir/$rel" "$backup/$rel"
done < "$stage/manifest"

replace() {
  local from=$1 to=$2
  sudo -n -- sh -eu -c '
    tmp=$(mktemp "${2%/*}/.alca-sprite.XXXXXX")
    trap '\''rm -f -- "$tmp"'\'' EXIT
    cat -- "$1" >"$tmp"
    chmod --reference="$2" "$tmp"
    chown --reference="$2" "$tmp"
    mv -fT -- "$tmp" "$2"
  ' sh "$from" "$to"
}
rollback() {
  local code=$?
  trap - ERR INT TERM
  set +e
  printf 'Atualização interrompida. Restaurando os arquivos de %s.\n' "$backup" >&2
  local failed=0
  while IFS= read -r rel; do replace "$backup/$rel" "$install_dir/$rel" || failed=1; done < "$stage/manifest"
  sudo -n -- systemctl restart alca-rng.service || failed=1
  if (( failed )); then printf 'A restauração precisa de revisão manual: %s\n' "$backup" >&2; fi
  exit "$code"
}
trap rollback ERR
trap 'false' INT TERM

while IFS= read -r rel; do
  replace "$stage/final/$rel" "$install_dir/$rel"
done < "$stage/manifest"
sudo -n -- systemctl restart alca-rng.service
healthy=0
for ((attempt=0; attempt<15; attempt++)); do
  if [[ "$(build 2>/dev/null)" = "$new" ]] && systemctl is-active --quiet alca-rng.service; then healthy=1; break; fi
  sleep 1
done
(( healthy ))
probe=$(cat "$stage/probe")
for sprite in "$probe" "$probe-shiny"; do
  curl -fsS --max-time 5 "http://127.0.0.1:4173/art/$sprite.png" -o "$stage/served.png"
  cmp -s "$stage/served.png" "$stage/final/public/art/$sprite.png"
done
sudo -n -- touch "$install_dir/public/.sprites-dez12"
trap - ERR INT TERM
printf 'Atualizado para %s. Backup dos arquivos anteriores: %s\n' "$new" "$backup"
