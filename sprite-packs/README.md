# Sprites da versão de navegador do Nexus Namek

Este lote contém 126 pares Base e Shiny do pacote geral, além de cinco pares do ZIP v5. O pacote geral exclui as pastas EVO e Extras. O ZIP v5 permanece byte a byte igual ao original.

As partes numeradas remontam os dois ZIPs. Execute os comandos abaixo dentro de `sprite-packs/` em um checkout do branch de sprites. O diretório de saída mantém o material de trabalho fora dos arquivos de produção.

```sh
set -eu
saida="$(mktemp -d)"
for arquivo in Alca-RNG-Sprites-Navegador.zip Naruto-Kurumi-Base-Shiny-v5.zip; do
  cat "parts/$arquivo.part-"* > "$saida/$arquivo"
done
cp SHA256SUMS "$saida/"
(cd "$saida" && sha256sum -c SHA256SUMS)
for arquivo in "$saida/"*.zip; do unzip -tq "$arquivo"; done
printf 'ZIPs em %s\n' "$saida"
```

Para integrar as imagens, confira primeiro o mapeamento da versão atual em `aws/`. Preserve as formas e variantes do catálogo. O jogo publicado serve o código de um checkout de produção separado do branch de sprites.
