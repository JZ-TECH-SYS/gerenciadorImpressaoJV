# JV-Printer

Gerenciador desktop de impressão do ClickExpress: consulta a fila de comandas da loja, imprime na
impressora do balcão (Windows e Linux) e confirma o papel para a API.

Desde a **v5.0** é só impressão: o MyZap (WhatsApp) saiu, porque o WhatsApp sai pela plataforma
JZ TECH ZAP. Cada computador tem o **próprio token**, que só imprime as comandas da própria loja.

## Fluxo

- Entrada: `main.js`
- Laço da fila (consulta a cada ~500 ms): `core/api/ticketWatcher.js`
- Consulta da fila: `core/api/consultarTickets.js` (`GET {apiUrl}cronImpressaoDiretav3/{idempresa}`)
- Impressão: `core/impressora/imprimirHtml.js`
  - Windows: `webContents.print({ silent: true })` num processo filho com limite de tempo.
  - Linux: ESC/POS local + CUPS (`lp`).
- Confirmação do papel, heartbeat (60 s), vias travadas e logs sob comando: `core/impressora/confirmacao.js`
- Falta de papel (v5.1): `sensorPapel.js` pergunta à impressora, `guardaPapel.js` segura a fila e reimprime o cupom
  cortado com "2ª VIA" (só na loja que passou no teste sem papel; nas outras é tudo como na 5.0), `testePapel.js` é a
  aba Papel (`core/impressora/`; o porquê em `docs/impressao/sensor-de-papel.md`)
- Computador acordado (v5.1.1): com o programa aberto ele não dorme sozinho (`powerSaveBlocker`, no `main.js`). No
  Vaqueiro ele dormia no meio do expediente e o cupom esperava alguém mexer no mouse: 11 vezes de 27/11 a 23/12/2026,
  até 25 min. A tela apaga normalmente; desligar, fechar a tampa ou mandar suspender continua valendo.
- Credencial da API: `core/api/tokenDoComputador.js`

## Token do computador (v5.0)

Toda chamada à API (fila, `impressao/resultado`, `impressao/heartbeat`, `impressao/logs`) usa
`Authorization: Bearer <token do computador>`; enquanto ele não existe, o `apiToken` antigo.

| Situação | O que o app faz |
|---|---|
| Veio da 4.x (`apiUrl` + `idempresa` + `apiToken` no config) | `POST impressao/dispositivo/registrar` com o token antigo. 200: guarda o token novo cifrado e apaga o `apiToken`. Rede/5xx: segue com o antigo e tenta de novo em 10 min. 409/401: tela **Conectar** |
| Instalação nova | Tela **Conectar** (usuário e senha do sistema) → `POST impressao/dispositivo/entrar` → guarda token e empresa (a senha não fica guardada) |
| Heartbeat responde `novo_token` (troca dos 30 dias) | Troca o guardado |
| A API responde 401 ao token do computador | Guarda o fato, mostra a tela **Conectar** e consulta a fila 1 vez por minuto até voltar. A fila local (vias vigiadas) fica |

O token fica no `config.json` do electron-store (chave `token_computador`), cifrado pelo
`safeStorage` (DPAPI do usuário do Windows). Sem cofre disponível, fica sem cifra e o log avisa.
Token e senha nunca vão para o log; os logs enviados por `enviar_logs` passam por máscara.

## Configuração

- `%APPDATA%\jv-printer\config.json` (`appId` `com.jvtech.printer`, `productName` `jv-printer`:
  mudar qualquer um dos dois muda a pasta e perde a configuração das lojas).
- Chaves: `apiUrl`, `idempresa`, `token_computador` (ou `apiToken` antes da troca), `printer`,
  `printer_paper_mm`, `impressao_pausadaPeloUsuario`, `impressao_tardios`.
- Na abertura, a 5.0 apaga o motor do MyZap que a 4.x baixava (`%LOCALAPPDATA%\jv-printer\myzap*`)
  e as chaves `myzap_*`/`clickexpress_*` do config (`core/limparMyZap.js`).

## Logs

- Windows: `%TEMP%\jv-printer\logs` · Linux: `/tmp/jv-printer/logs`
- `YYYY-MM-DD-log-impressora.jsonl` (impressão e token; é o que `enviar_logs` manda) e
  `YYYY-MM-DD-log-sistema.jsonl`.

## Atualização

`electron-updater` pelo GitHub Releases deste repositório: busca na abertura e a cada 45 min e
instala quando não há impressão em andamento. Push na `main` publica release (a frota atualiza);
`workflow_dispatch` numa branch gera só o instalador do run, para testar numa máquina antes
(veja `docs/impressao/roteiro-ensaio-impressao-travada.md`).

## Desenvolvimento

```bash
pnpm install
pnpm start        # electron .
pnpm test         # node --test test/*.test.js (sem Electron nem Windows)
pnpm run dist:win64
```

## Licença

MIT.
