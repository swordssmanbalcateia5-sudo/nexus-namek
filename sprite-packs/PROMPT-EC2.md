# Prompt para atualizar os sprites do Nexus Namek no EC2

O terminal está conectado ao Ubuntu do EC2. Faça a atualização visual do
Nexus Namek, nosso jogo de navegador, e valide o deploy.

Use `swordssmanbalcateia5-sudo/nexus-namek`. Os arquivos estão no branch
`sprites-navegador-dez12`, pasta `sprite-packs/`. Baixe esse branch em
uma pasta temporária e remonte os dois ZIPs seguindo `sprite-packs/README.md`.
Confirme os SHA-256 e a integridade antes de extrair. Ignore EVOs, Extras e
formas sem correspondência exata no catálogo existente.

1. Identifique a build em execução com `/api/health` e o diretório ativo
   pelo serviço `alca-rng`. O repositório usa `aws/`, com instalação padrão
   em `/opt/alca-rng`, banco em `/var/lib/alca-rng` e proxy Caddy. Valide
   esses dados no servidor. Não imprima o conteúdo do .env nem chaves.
2. Prepare as mudanças em uma cópia isolada, usando o código compatível com
   a build em execução. Confira se a main tem mudanças de lógica que ainda
   não estão no servidor. Nesse caso, mantenha o deploy restrito ao lote
   visual, sem puxar atualizações de jogo junto.
3. Mapeie cada PNG por ID interno, forma e variante Base/Shiny. Para Kakashi,
   Madara, Obito, Pain e Kurumi use o v5 apenas com correspondência de forma
   confirmada. Use o pacote geral para os demais. Quando houver dúvida ou
   personagem ausente, preserve a arte antiga e informe no relatório.
4. Reaproveite os caminhos e a resolução de arte existentes. Preserve
   as regras de acesso de `aws/private/art`. Preserve também IDs, saves,
   chances, balanceamento, animações, inimigos, fundos e efeitos. Atualize
   a versão em index.html, sw.js, _worker.js e package.json conforme a
   convenção do projeto para evitar imagens antigas em cache.
5. Rode `npm test` em `aws/` e valide o carregamento de exemplos Base e
   Shiny. Faça backup privado dos arquivos que serão trocados, publique
   apenas o lote validado e reinicie `alca-rng` se necessário pela atualização
   do Worker. Preserve .env, Caddy, serviço, banco e dados dos jogadores.
6. Confirme `/api/health` e confira se os sprites novos são servidos pelo
   jogo. Se a saúde do serviço ou os testes falharem, reverta os arquivos
   alterados e confirme que a build anterior voltou. Responda com a versão
   em produção, os testes executados e os arquivos que ficaram de fora.
