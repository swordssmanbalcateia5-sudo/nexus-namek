# Instalação do Alca RNG na EC2

## Teste no seu computador

1. Instale o [Node.js 24](https://nodejs.org/) e clone este repositório.
2. Abra um terminal na pasta [`aws/`](../aws/) e execute `npm start`.
3. Abra `http://127.0.0.1:4173/` e crie uma conta de teste. Para verificar a API, abra `http://127.0.0.1:4173/api/health`.

O comando cria um SQLite em `data/alca.sqlite` para o teste. As dependências já vêm no Node.js. O comando `npm test` executa os testes do jogo.

## Teste com a cópia do banco do Cloudflare

Com o Wrangler autenticado no Cloudflare, exporte uma cópia do banco existente:

```sh
npx wrangler d1 export NOME_DO_BANCO --remote --output=backup-d1.sql
npm run import-d1 -- backup-d1.sql data/alca-migrado.sqlite
```

O primeiro comando usa o nome do banco no painel, que pode ser diferente de `NEXUS_DB`. Guarde o arquivo SQL em um local privado. O importador exige um novo arquivo de destino, confere a integridade e imprime a quantidade de contas encontradas.

Copie `.env.example` para `.env` e ajuste `ALCA_DB=./data/alca-migrado.sqlite`. Reinicie com `npm start` e entre pelo código de acesso de uma conta existente. Confira o progresso, a lista de personagens e a sincronização.

## Deploy na EC2

Para o grupo do Alca RNG, comece com uma `t4g.micro` de 1 GB, Ubuntu Server 24.04 LTS Arm64, 10 GiB de disco `gp3` e créditos de CPU no modo Standard.

1. Instale Node.js 24 e Caddy. Crie um usuário de sistema `alca`, coloque o conteúdo da pasta `aws/` em `/opt/alca-rng/releases/inicial`, crie o link `sudo ln -s /opt/alca-rng/releases/inicial /opt/alca-rng/current` e dê a esse usuário acesso de leitura ao código e escrita na pasta de dados. Use `/var/lib/alca-rng` para o banco persistente. Crie o `.env` a partir de `.env.example` e configure a permissão `600` com proprietário `alca`.
2. No `.env`, configure `ALCA_HOST=127.0.0.1`, `ALCA_PORT=4173`, `ALCA_DB=/var/lib/alca-rng/alca.sqlite`, `ALCA_PUBLIC_URL=https://jogo.seudominio.com.br` e `ALCA_TRUST_PROXY=1`. Use o domínio real e o caminho exato do arquivo SQLite importado.
3. No grupo de segurança da EC2, permita as portas 80 e 443 para servir o jogo e restrinja o SSH ao seu IP. Aponte o DNS do domínio para o IPv4 público da instância. Use `deploy/Caddyfile` como modelo para o Caddy e substitua o domínio. Mantenha o Node na porta local 4173 e passe o tráfego externo pelo Caddy.
4. Copie `deploy/alca-rng.service` para `/etc/systemd/system/`. Execute `command -v node` e ajuste `ExecStart` se o caminho do Node for diferente. Habilite e inicie o serviço com `sudo systemctl daemon-reload` e `sudo systemctl enable --now alca-rng`.
5. Para login pelo Google ou Discord, adicione as respectivas variáveis de ambiente da amostra ao `.env` e registre os retornos `https://jogo.seudominio.com.br/api/auth/google/callback` e `https://jogo.seudominio.com.br/api/auth/discord/callback` no provedor. O código de acesso funciona sem essas integrações.
6. Teste `/api/health` pelo domínio HTTPS, a entrada com uma conta existente e um ciclo de exploração. Para a migração definitiva, pause as gravações no Cloudflare e importe uma nova exportação em um arquivo SQLite novo antes de iniciar a produção na AWS. Faça backups do banco usando a API de backup do SQLite ou com o serviço parado.

Guarde `.env`, chaves SSH, exportações do D1 e backups do SQLite fora do repositório.

## Atualização da Build 61 para a Build 62

A Build 62 migra o banco SQLite da versão 4 para a 5 ao iniciar. Antes da troca, pare o serviço e faça uma cópia privada do banco indicado em `ALCA_DB`, junto de eventuais arquivos `-wal` e `-shm`, e do código instalado. Preserve o `.env` de produção ao copiar a nova versão. Após reiniciar o serviço, confira se `/api/health` informa `nexus-namek-62` e teste uma conta existente. Para voltar à Build 61, restaure também o banco anterior à migração.

A recuperação do progresso AFK usa um orçamento de tempo por requisição: cada lote simula encontros por até `ALCA_RECOVERY_MS` milissegundos (padrão 50, sempre pelo menos um encontro), e o navegador pede o lote seguinte após 100 ms. A simulação de cada requisição fica limitada a esse tempo (a leitura e a gravação do banco vêm à parte), e 12 horas de ausência costumam caber em poucas requisições. Na EC2 de 1 GB, o padrão de 50 ms é seguro. Valores muito menores aumentam o número de requisições da recuperação. `ALCA_RECOVERY_BATCH`, se configurado, passa a ser só um teto de encontros por lote. O modo conservador e a sincronização de progresso recente continuam usando lotes de seis.

A Build 63 usa o mesmo esquema SQLite da Build 62. Se estiver atualizando diretamente da Build 61, siga o procedimento de backup acima e confira `nexus-namek-63` em `/api/health` após reiniciar.

## Atualização para a Build 68

A Build 68 vem da `main` do GitHub. Faça um backup privado do banco e do código instalado antes da troca. Copie as pastas `aws/public/` e `aws/server/` e o arquivo `aws/package.json` da nova versão para `/opt/alca-rng/`. Mantenha o `.env` da EC2 e reinicie o serviço. O endpoint `/api/health` deve informar `nexus-namek-68`.

A atualização a partir da Build 63 usa o mesmo esquema SQLite (v5). Ao carregar uma campanha que já venceu o chefe do Mundo 10, o jogo libera o Mundo 11. Se precisar retornar a uma build anterior após gravar progresso novo, restaure o backup do banco junto do código.

## Atualização sem queda

A partir desta versão, atualize com `deploy/atualizar.sh`. Ele serve para qualquer build e substitui os scripts específicos, como o `atualizar-build76.sh`. O jogo continua no ar durante todo o processo. O serviço só reinicia no fim, por 1 a 3 segundos, e o Caddy segura as requisições nesse intervalo em vez de responder erro.

Antes da primeira vez:

1. Atualize o Caddy com o `deploy/Caddyfile` desta versão (linhas `lb_try_duration` e `lb_try_interval`) e rode `sudo systemctl reload caddy`. O reload do Caddy não derruba conexões.
2. Confira que `ALCA_DB` no `/opt/alca-rng/.env` é um caminho absoluto, como `/var/lib/alca-rng/alca.sqlite`. O script se recusa a continuar com um caminho relativo, porque cada build roda de uma pasta diferente.

Para atualizar para um commit, tag ou branch do GitHub:

```sh
curl -fsSLO https://raw.githubusercontent.com/swordssmanbalcateia5-sudo/nexus-namek/main/aws/deploy/atualizar.sh
sudo bash atualizar.sh COMMIT --testar
```

Use `--pasta /caminho/da/pasta/aws` para instalar uma cópia que já está no servidor. `--testar` roda os testes antes da troca, sem afetar o jogo.

O script segue esta ordem:

1. Baixa o código e prepara a release em `/opt/alca-rng/releases/<build>-<commit>-<data>`.
2. Faz o backup do banco em `/var/backups/alca-rng/<release>/` pela API de backup do SQLite, com o servidor rodando.
3. Sobe a nova build na porta 4199, com uma cópia do banco e sem avisos do Discord, e confere o `/api/health`. Se ela não responder, nada é trocado.
4. Na primeira vez, copia a instalação atual para `releases/<build>-instalacao-original` e cria o drop-in `/etc/systemd/system/alca-rng.service.d/releases.conf`, que faz o serviço rodar de `/opt/alca-rng/current`.
5. Aponta `/opt/alca-rng/current` para a nova release, reinicia o serviço e confere o `/api/health`. Se a nova build não responder, volta sozinho para a anterior.
6. Mantém as cinco releases mais recentes.

Para voltar à build anterior, use `sudo bash /opt/alca-rng/current/deploy/atualizar.sh --voltar`. Se a build desfeita migrou o esquema do banco, restaure também o backup dela, com o serviço parado.
