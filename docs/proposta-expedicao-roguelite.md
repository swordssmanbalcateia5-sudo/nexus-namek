# Proposta: Expedição com rotas e relíquias

Proposta para a Expedição do Alca RNG a partir da Build 86. O documento aguarda revisão; nada aqui foi implementado.

**Proposta:** a Expedição passa a pedir decisões entre os encontros. Antes de cada luta, o jogador escolhe uma rota (Segura, Normal, Elite ou Evento). Nos acampamentos, escolhe uma relíquia que vale até o fim da tentativa. Cada tentativa enche um baú bônus, que o jogador leva inteiro se sair a tempo e só pela metade se perder. As tentativas passam a vir de um único conjunto diário, e cada uma rende mais para compensar.

A exploração AFK e o sorteio da campanha não mudam. A Expedição vira o lugar onde jogar com atenção rende mais que deixar no automático, e nenhuma captura fica em risco.

## O problema

Hoje a Expedição é a maior fonte de raros do jogo, mas não pede decisão nenhuma.

| Fato | Onde está |
| --- | --- |
| Cada vitória entrega um recruta na hora. Perder ou abandonar não tira nada | `server/expedition.js`, `captures.push` em `expeditionFight` |
| São 5 tentativas **por dificuldade** por dia, 25 no total | `expedition-rules.js`, `ATTEMPTS=5` |
| A escolha de dificuldade não custa nada, porque cada uma tem sua cota | idem |
| O avanço automático da Build 86 dispara a próxima luta sozinho a cada 2,5 s | `app.js`, `advanceExpeditionAutomatically` |
| A única decisão dentro da tentativa é curar ou reviver um aliado a cada 5 andares | `expeditionRest` |

Valores esperados por tentativa completa (50 andares), calculados com as fórmulas atuais:

| Dificuldade | Mítica+ | Divina+ | Secreta+ |
| --- | --- | --- | --- |
| Treino | 3,21 | 0,59 | 0,05 |
| Leve | 4,13 | 0,78 | 0,09 |
| Padrão | 4,83 | 0,93 | 0,12 |
| Difícil | 6,69 | 1,31 | 0,20 |
| Extrema | 8,78 | 1,75 | 0,29 |
| **25 tentativas completas** | **138,2** | **26,8** | **3,8** |

Para comparação, uma janela AFK no teto (2.400 encontros, até 50% de chance de recruta) rende cerca de 12 Mítica+.

Cerca de 35% das Míticas+ de uma tentativa vêm dos andares 41 a 50, onde o multiplicador de sorte chega a 33,85× na Extrema. Ir mais fundo é quase tudo, então qualquer decisão que mude a sobrevivência pesa muito.

## Princípios

1. **Decisão, não clique.** Cada escolha troca risco por recompensa. Clicar rápido não dá vantagem.
2. **Capturas nunca ficam em risco.** O recruta de cada vitória continua sendo entregue na hora, e o Auto-sell continua funcionando. O risco fica só no baú bônus.
3. **O automático joga bem, mas sem ambição.** Com o avanço automático ligado, o jogo sempre escolhe Normal e a primeira relíquia oferecida. Quem escolhe na mão ganha de 15% a 25% a mais em valor esperado.
4. **O servidor decide tudo.** Ofertas de rota e de relíquia são sorteadas no servidor com `secureDraw` e gravadas na tentativa. O cliente só envia o índice escolhido.
5. **A economia diária fica parecida.** Menos tentativas, cada uma mais rica. O jogador forte ganha quase o mesmo que hoje. O jogador médio ganha um pouco mais.

## As mudanças

### 1. Conjunto único de tentativas

- `ATTEMPTS` deixa de ser por dificuldade: passa a ser um conjunto de **10 tentativas por dia**, compartilhado por todas as dificuldades.
- Para compensar, toda a Expedição ganha um **fator de foco** `k = 1,5` aplicado ao `luckMultiplier`.

Impacto diário com tentativas completas:

| Perfil | Hoje | Proposta (10 tentativas, k = 1,5) |
| --- | --- | --- |
| Forte: hoje faz as 25, amanhã 10 na Extrema | 138,2 Míti+ · 26,8 Divi+ · 3,8 Secr+ | 131,7 · 26,2 · 4,4 |
| Médio: hoje faz Treino, Leve e Padrão (15 tentativas), amanhã 10 no Padrão | 60,9 Míti+ | 72,5 Míti+ |

A Secreta+ sobe cerca de 16% para o jogador forte. É o ponto a vigiar na primeira semana.

O fator `k` e o tamanho do conjunto são parâmetros, não constantes de projeto. Os valores finais dependem da etapa 0 (medição).

### 2. Rotas entre os encontros

Depois de cada vitória, o servidor sorteia **2 ou 3 rotas** para o próximo encontro, sempre incluindo Normal.

| Rota | Inimigos | Sorte do andar | Observação |
| --- | --- | --- | --- |
| Segura | ×0,85 nos atributos ofensivos | ×0,8 | Para quem está com a equipe ferida |
| Normal | ×1 | ×1 | Sempre oferecida e padrão do automático |
| Elite | ×1,15 nos atributos ofensivos | ×1,3 | Também soma +1 item ao baú |
| Evento | sem luta | sem recruta | Troca o recruta do andar por um evento (ver abaixo) |

- O encontro em si continua o mesmo da tabela `ENCOUNTERS`. A rota só ajusta `enemyFactor` e o multiplicador de sorte daquele andar.
- A sorte de rota é a **única** forma de mudar a sorte dentro da tentativa. Relíquias não mexem em sorte, para que bônus não se multipliquem.
- Ganho calculado na Extrema com k = 1,5, escolhendo Elite nos andares 31 a 50: **+19% de Mítica+** em relação a só Normal (13,2 → 15,7 por tentativa), se a equipe sobreviver. O risco de perder mais cedo é o que equilibra.

**Eventos de rota** (no máximo 1 a cada 5 andares):

| Evento | Escolha |
| --- | --- |
| Santuário | 1 relíquia extra entre 3 |
| Fonte | Cura 35% dos PV de todos os aliados vivos |
| Mercador | Troca 1 item do baú por 1 relíquia, ou 2 itens do baú por reviver um aliado com 50% dos PV |

### 3. Relíquias

No acampamento (a cada 5 andares, como hoje), o jogador escolhe 1 relíquia entre 3, além de curar ou reviver. As relíquias valem até o fim da tentativa e só usam os atributos e mecânicas que já existem.

| Relíquia | Efeito |
| --- | --- |
| Lâmina afiada | +12% de ataque e magia para a equipe |
| Couraça | +15% de defesa e resistência |
| Vigor | +15% de PV máximos (os PV atuais sobem na mesma proporção) |
| Fôlego | A cura passiva por vitória sobe de 12% para 20% |
| Acampamento farto | Curar no acampamento passa de 55% para 80%, e reviver de 35% para 50% |
| Último suspiro | Uma vez por tentativa, o primeiro aliado que cair volta com 25% dos PV no andar seguinte |
| Especialista de {universo} | +25% de atributos para aliados do universo sorteado |
| Contra {universo} | −15% nos atributos ofensivos de inimigos do universo sorteado |
| Saqueador | +1 item ao baú a cada vitória em rota Elite |
| Cofre reforçado | Se a tentativa terminar em derrota, leva 75% do baú em vez de 50% |

- Relíquias do mesmo tipo não se acumulam. Se uma relíquia repetida for sorteada, o servidor oferece outra.
- Os bônus de atributo são aplicados sobre os lutadores gravados em `run.party` no momento da luta, sem alterar a equipe original.

### 4. Baú da tentativa

O baú acumula itens que já existem no jogo e pesa contra o marco de dano da raide diária.

| Gatilho | Conteúdo |
| --- | --- |
| A cada 10 andares vencidos | 1 Essência de Despertar |
| Andares 25 e 50 | 1 ficha de trait |
| Vitória em rota Elite | +1 marca de baú (cada 5 marcas viram 1 Essência) |
| Tentativa completa na Difícil ou Extrema | 1 Catalisador de Trait |

- **Sair** (`expeditionLeave`) em qualquer acampamento: leva o baú inteiro.
- **Perder**: leva 50% de cada item, arredondado para baixo (75% com Cofre reforçado).
- Teto do baú por tentativa completa na Extrema: 5 Essências dos marcos de andar, mais até 4 pelas marcas de Elite (20 andares em Elite ÷ 5) e mais as do Saqueador, além de 2 fichas e 1 Catalisador. Com 10 tentativas por dia, o teto diário fica alto. Por isso, o baú também tem um **limite diário de 8 Essências, 6 fichas e 2 Catalisadores**. O que passar disso vira ouro, pela tabela do mercado.

O baú é a única coisa que se perde. É ele que dá peso à decisão de sair ou continuar.

## Para o jogador

1. Ao escolher a dificuldade, a tela mostra quantas tentativas restam no dia: "7/10 tentativas hoje".
2. Depois de cada vitória, os botões "Lutar no encontro N" dão lugar a 2 ou 3 cartões de rota, com o efeito de cada uma escrito.
3. No acampamento, o jogador cura ou revive um aliado (como hoje) e escolhe 1 de 3 relíquias.
4. Uma barra lateral mostra as relíquias ativas e o conteúdo do baú.
5. O botão "Abandonar tentativa" vira "Sair com o baú", e só fica ativo nos acampamentos.
6. O resumo da tentativa passa a mostrar as rotas escolhidas, as relíquias e o baú recebido.

**Avanço automático:** continua existindo. Ele escolhe Normal, cura o aliado com menos PV e pega a primeira relíquia oferecida. Um selo "Automático" aparece no resumo da tentativa.

## Como funciona por dentro

Toda a lógica fica em `server/expedition.js` e `expedition-rules.js`. O caminho de ações já tem as travas necessárias: `sequence`, dia do `dailyCycle`, revisão do save e `secureDraw`.

- **Versão da tentativa:** `run.version = 2`. Tentativas sem versão seguem o fluxo linear atual até acabar, para não quebrar quem estiver no meio de uma durante o deploy.
- **Tentativas do dia:** `state.expedition.attempts` deixa de ser um mapa por dificuldade e vira `{day, used}`. Na migração, o dia corrente conta a soma das tentativas já usadas, com teto em 10.
- **Ofertas:** ao vencer um andar, `expeditionFight` grava `run.offer = {floor, routes:[...]}` usando o `random` do contexto. Em andares de acampamento, também grava `run.relicOffer = [...]`.
- **Ações:**
  - `expeditionFight` passa a exigir `action.route`, que precisa ser um índice válido de `run.offer.routes`. Tentativas `version 2` sem rota são recusadas.
  - Nova ação `expeditionRelic {index}`: só no acampamento, uma vez por acampamento, com índice dentro de `run.relicOffer`.
  - `expeditionLeave` só é aceita com `status === 'camp'` em andar de acampamento ou no início, e entrega o baú inteiro.
  - A derrota entrega o baú reduzido no mesmo `expeditionFight` que resolve a luta.
- **Rotas no combate:** `expeditionEnemies` recebe um `routeFactor` multiplicado no `enemyFactor` dos atributos ofensivos. `tierWeights` recebe um `routeLuck` multiplicado no resultado de `luckMultiplier`.
- **Relíquias no combate:** aplicadas em `left`, antes de `applyHealth`, sobre cópias dos lutadores. `run.party` não muda.
- **Baú:** `run.chest = {essence, traitItems, catalyst, marks}`. Na entrega, `grantItems` e o limite diário em `state.expedition.chestDay`.
- **Cliente:** `renderExpedition` troca os botões pelos cartões de rota e relíquia. `advanceExpeditionAutomatically` passa a enviar `route` com o índice da Normal e escolhe a relíquia 0.

## Plano em PRs pequenas

Cada etapa entra sozinha, com testes, e o jogo continua funcionando entre elas.

0. **Medição** (antes de mudar qualquer regra). Registrar por tentativa: dificuldade, andar final, status (`lost`, `left`, `complete`), uso do automático, duração e recrutas por tier. Uma ou duas semanas de dados para calibrar `k`, o tamanho do conjunto e os fatores de rota.
1. **Conjunto único e fator de foco.** Migração das tentativas e `k` configurável. Testes: migração no meio do dia, limite de 10, dificuldade livre dentro do conjunto.
2. **Rotas.** Ofertas no servidor, `action.route` validada, fatores de inimigo e de sorte. Testes: rota fora da oferta é recusada, a oferta não muda ao recarregar, tentativas antigas seguem lineares.
3. **Relíquias.** Oferta, escolha e aplicação no combate. Testes: só no acampamento, uma por acampamento, sem repetição, `run.party` intacta.
4. **Baú.** Acúmulo, saída, derrota e limite diário. Testes: sair entrega 100%, perder entrega 50% arredondado para baixo, limite diário convertido em ouro.
5. **Eventos de rota.** Santuário, Fonte e Mercador.
6. **Ajuste fino** com os dados da etapa 0.

As etapas 1 e 2 já trazem a mudança principal: a dificuldade vira uma escolha real e cada andar pede uma decisão.

## Como medir, riscos e decisões

**Sucesso:**

- A diferença de andar final médio entre tentativas manuais e automáticas fica entre 15% e 25% de valor esperado, nem zero nem enorme.
- O total diário de Mítica+, Divina+ e Secreta+ vindo da Expedição fica dentro de ±10% do valor de antes da mudança.
- Mais tentativas terminam em saída voluntária com baú, sinal de que a decisão de sair pesa.

**Riscos:**

- **Corte para quem faz as 25 tentativas hoje.** O jogador forte perde até 5% de Mítica+ (138 → 132). Comunicar como "menos tentativas, cada uma rende 50% mais".
- **Inflação de Secreta+.** O fator `k` aumenta mais os tiers altos. Se a Secreta+ diária subir mais de 15%, reduzir `SECRET_RATE_FACTORS` na mesma proporção.
- **Script escolhendo rotas.** As ofertas são do servidor e o ganho máximo é limitado pelas 10 tentativas, mas um script pode escolher Elite sempre. O risco de perder mais cedo é a trava natural.
- **Tentativas mais longas.** Escolher rota a cada andar deixa a tentativa mais lenta. Com 10 tentativas, o tempo diário ainda fica abaixo do atual de 25.

**Decisões para o Tydas:**

- [ ] Conjunto de 10 tentativas por dia, ou manter 5 por dificuldade e só acrescentar rotas e relíquias
- [ ] Valor inicial do fator de foco (`k = 1,5`)
- [ ] O que se perde na derrota: metade do baú (proposto) ou o baú inteiro
- [ ] Avanço automático escolhe Normal (proposto) ou Segura
- [ ] Começar só pelas etapas 0 a 2 antes de relíquias e baú

---

*Os números de valor esperado foram calculados reimplementando `tierWeights` e `luckMultiplier` a partir do código da Build 86. Taxa de vitória e duração das lutas não foram simuladas. Elas dependem da etapa 0.*
