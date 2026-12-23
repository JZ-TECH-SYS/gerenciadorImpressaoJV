/* ─── Main process — JV Printer v5 (só impressão) ────────────────────
 * Gerenciador de impressão do ClickExpress. A 5.0 tirou o MyZap inteiro (o
 * WhatsApp sai pela plataforma JZ TECH ZAP) e trocou o TOKEN_JV, um só para
 * todas as lojas, pelo token do computador (core/api/tokenDoComputador.js).
 * O subsistema de IMPRESSÃO segue como estava (ticketWatcher/imprimirHtml).
 * ──────────────────────────────────────────────────────────────────── */

if (process.platform !== 'win32') {
  try { require('fix-path')(); } catch (_e) { /* melhor esforco */ }
}

const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  dialog,
  ipcMain,
  crashReporter,
  powerSaveBlocker,
  shell
} = require('electron');

// Estabilidade com drivers de impressora térmica (EPSON TM-T etc.):
// crashes nativos do GPU process matavam o app inteiro sem log.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('disable-software-rasterizer');

// Crash reporter ANTES de tudo — dumps nativos (Chromium/V8) locais.
crashReporter.start({
  submitURL: '',
  uploadToServer: false,
  compress: false
});

// v4.2.3: processo filho de impressão (core/impressora/imprimirHtml.js) — imprime uma via e
// sai. Sem single-instance lock, bandeja, auto-update nem watchers.
const argFilhoImpressao = process.argv.find((a) => a.startsWith('--jv-imprimir='));
if (argFilhoImpressao) {
  require('./core/impressora/imprimirHtml').rodarFilho(argFilhoImpressao.slice('--jv-imprimir='.length));
  return;
}

const { autoUpdater } = require('electron-updater');

const path = require('path');
const Store = require('electron-store');
const {
  info, warn, error,
  abrirPastaLogs, limparLogsAntigos, criarArquivoAjuda
} = require('./core/utils/logger');
const { startWatcher: startPrintWatcher, stopWatcher: stopPrintWatcher, getPrintingStatus, isPrinting } = require('./core/api/ticketWatcher');
const {
  enviarHeartbeat, startHeartbeat: startPrintHeartbeat, stopHeartbeat: stopPrintHeartbeat, startVigiaTardia, stopVigiaTardia,
} = require('./core/impressora/confirmacao');
const tokenDoComputador = require('./core/api/tokenDoComputador');
const { limparMyZap } = require('./core/limparMyZap');
const { openLogViewer } = require('./core/windows/logViewer');
const { createAppWindow, getAppWindow } = require('./core/windows/appWindow');
const trayManager = require('./core/windows/tray');
const { registerPrinterHandlers } = require('./core/ipc/printers');
const { attachAutoUpdaterHandlers, checkForUpdates, getUpdaterStatus } = require('./core/updater');
const { offerPerUserMigration, redirectToPerUserIfInstalled } = require('./core/migracaoInstalador');
const imprimirHTML = require('./core/impressora/imprimirHtml');
const sensorPapel = require('./core/impressora/sensorPapel');
const guardaPapel = require('./core/impressora/guardaPapel');
const { testar: testarPapel } = require('./core/impressora/testePapel');

// v5.0: a tela Conectar (usuário e senha) mora na aba Configurações da janela única.
const abrirConectar = () => createAppWindow('config');

Menu.setApplicationMenu(null);

const AUTO_LAUNCH_ARGS = ['--autostart'];
const hasSingleInstanceLock = app.requestSingleInstanceLock();

const store = new Store({
  defaults: {
    idempresa: '',
    apiUrl: '',
    printer: ''
  }
});
// A tela lê o store por aqui: só chaves sem segredo (token nenhum vai para a tela).
const CHAVES_DA_TELA = new Set(['printer', 'printer_paper_mm', 'idempresa', 'apiUrl']);

let printing = false;

function toast(msg) {
  new Notification({
    title: 'JV Printer',
    body: msg,
    icon: path.join(__dirname, 'assets/icon.png')
  }).show();
}

function hasValidConfigImpressao() {
  return !!store.get('apiUrl') && !!store.get('printer');
}

function rebuildTrayMenu() {
  trayManager.rebuildMenu();
}

/* ── PAPEL (v5.1): acabou → janela por cima, aviso do Windows e apito até trocar a bobina ── */
let campainha = null;
function silenciarPapel() { clearInterval(campainha); campainha = null; }

function avisarFaltaDePapel(estado) {
  let motivo = 'Acabou o papel da impressora. Troque a bobina:';
  if (estado.papel === 'tampa') motivo = 'A tampa da impressora esta aberta:';
  if (estado.muda) motivo = 'A impressora nao responde. Confira se esta ligada e com papel:';
  toast(`${motivo} os pedidos esperam e saem sozinhos.`);
  // por cima de tudo, sem roubar o teclado de quem está no caixa
  createAppWindow('inicio', { semFoco: true }).setAlwaysOnTop(true);
  silenciarPapel();
  shell.beep();
  const ate = Date.now() + 30 * 60 * 1000; // loja que já fechou: não apita a noite inteira (o aviso fica na tela)
  campainha = setInterval(() => (Date.now() < ate ? shell.beep() : silenciarPapel()), 4000);
  enviarHeartbeat(); // a tela Pedidos avisa na hora, sem esperar o sinal de 60 s (nunca lança)
}

// a virada para "pouco papel", uma vez por bobina
const avisarPoucoPapel = () => toast('O papel da impressora esta acabando. Deixe outra bobina por perto.');

function calarAvisoDePapel() {
  silenciarPapel();
  getAppWindow()?.setAlwaysOnTop(false);
}

function papelVoltou(estado) {
  calarAvisoDePapel();
  toast(estado.ignorado ? 'Imprimindo sem conferir o papel.' : 'Papel de volta: a impressao continua.');
  enviarHeartbeat();
}

/* ── IMPRESSÃO: liga/pausa (pausa PERSISTIDA — sobrevive a restart) ── */
function isImpressaoPausadaPeloUsuario() {
  return store.get('impressao_pausadaPeloUsuario') === true;
}

function startPrintingIfConfigured(trigger = 'runtime') {
  if (printing) return true;
  if (!hasValidConfigImpressao()) return false;
  if (isImpressaoPausadaPeloUsuario()) return false;
  printing = true;
  startPrintWatcher();
  info('Servico de impressao iniciado', { metadata: { trigger } });
  rebuildTrayMenu();
  return true;
}

function setImpressaoPausada(pausada) {
  store.set('impressao_pausadaPeloUsuario', Boolean(pausada));
  if (pausada) {
    printing = false;
    stopPrintWatcher();
    calarAvisoDePapel(); // pausada, a tela fala da pausa
    toast('Impressao automatica pausada.');
    info('Impressao pausada pelo usuario');
  } else {
    if (startPrintingIfConfigured('retomada_manual')) {
      toast('Impressao automatica retomada.');
    } else {
      toast('Configure a impressora para retomar a impressao.');
    }
  }
  rebuildTrayMenu();
}

function togglePrinting() {
  setImpressaoPausada(!isImpressaoPausadaPeloUsuario());
}

function focusExistingWindow() {
  const targetWindow = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed());
  if (!targetWindow) {
    return false;
  }

  if (targetWindow.isMinimized()) {
    targetWindow.restore();
  }

  targetWindow.show();
  targetWindow.focus();
  return true;
}

function showPrimaryInstance() {
  if (focusExistingWindow()) {
    return;
  }

  if (tokenDoComputador.estado().precisaConectar) {
    abrirConectar();
    return;
  }

  createAppWindow();
}

function handleSecondInstanceLaunch() {
  const revealPrimaryInstance = () => {
    info('Nova execucao detectada; mantendo apenas a instancia principal.', {
      metadata: { pid: process.pid }
    });
    showPrimaryInstance();
    toast('JV Printer ja esta em execucao');
  };

  if (app.isReady()) {
    revealPrimaryInstance();
    return;
  }

  app.whenReady().then(revealPrimaryInstance).catch(() => {});
}

function configureAutoLaunch() {
  if (!app.isPackaged) {
    info('Inicializacao com o sistema ignorada em ambiente de desenvolvimento.', {
      metadata: { platform: process.platform, execPath: process.execPath }
    });
    return;
  }

  if (!['win32', 'darwin'].includes(process.platform)) {
    warn('Inicializacao com o sistema nao suportada nesta plataforma via Electron.', {
      metadata: { platform: process.platform }
    });
    return;
  }

  const loginItemSettings = { openAtLogin: true };

  if (process.platform === 'win32') {
    loginItemSettings.path = process.execPath;
    loginItemSettings.args = AUTO_LAUNCH_ARGS;
    loginItemSettings.enabled = true;
  } else if (process.platform === 'darwin') {
    loginItemSettings.openAsHidden = true;
  }

  app.setLoginItemSettings(loginItemSettings);
}

function handleUpdateCheck() {
  // Busca MANUAL (botao/tray): com toasts de progresso e de "nada novo".
  checkForUpdates(autoUpdater, { toast, warn }, { manual: true });
}

let appUpdateCheckTimer = null;
const APP_UPDATE_CHECK_INTERVAL_MS = 45 * 60 * 1000;

// O app vive semanas na bandeja: checar update SO no boot deixava clientes
// para tras. Agora: boot + a cada 45min, sempre silencioso.
function scheduleAppUpdateChecks() {
  checkForUpdates(autoUpdater, { toast, warn });

  if (appUpdateCheckTimer) return;
  appUpdateCheckTimer = setInterval(() => {
    checkForUpdates(autoUpdater, { toast, warn });
  }, APP_UPDATE_CHECK_INTERVAL_MS);
}

/** v5.0: este computador só volta pelo login (registrar 409, credencial recusada): tela Conectar. */
function pedirConexao() {
  toast('Conecte este computador: entre com o usuario e a senha do sistema.');
  abrirConectar();
}

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', handleSecondInstanceLaunch);

  attachAutoUpdaterHandlers(autoUpdater, { toast, isPrinting });

  app.whenReady().then(() => {
    if (redirectToPerUserIfInstalled({ app })) {
      return;
    }

    configureAutoLaunch();

    // v5.1.1: com o programa aberto o computador não dorme sozinho. Dormindo, o pedido espera alguém mexer no mouse: no
    // Vaqueiro foram 11 vezes em um mês no meio do expediente, até 25 min. A tela apaga do mesmo jeito.
    powerSaveBlocker.start('prevent-app-suspension');

    // Crash de qualquer renderer (janela de impressao inclusa) vira log —
    // e NAO derruba o app (protecao critica das impressoras termicas).
    app.on('render-process-gone', (_event, webContents, details) => {
      const crashInfo = {
        reason: details.reason,
        exitCode: details.exitCode,
        url: webContents?.getURL?.()?.substring(0, 200) || 'desconhecida',
        title: webContents?.getTitle?.() || 'sem titulo'
      };
      error('CRASH RENDERER: processo de renderizacao morreu', {
        metadata: { ...crashInfo, area: 'render-process-gone' }
      });
      try {
        const crashLine = JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'CRASH_RENDERER',
          ...crashInfo
        }) + require('os').EOL;
        const crashLogPath = require('path').join(require('os').tmpdir(), 'jv-printer', 'logs', 'crash.log');
        require('fs').appendFileSync(crashLogPath, crashLine, 'utf8');
      } catch (_e) { /* melhor esforco */ }
    });

    app.on('child-process-gone', (_event, details) => {
      const crashInfo = {
        type: details.type,
        reason: details.reason,
        exitCode: details.exitCode,
        name: details.name || 'desconhecido'
      };
      error('CRASH CHILD: processo filho morreu', {
        metadata: { ...crashInfo, area: 'child-process-gone' }
      });
      try {
        const crashLine = JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'CRASH_CHILD',
          ...crashInfo
        }) + require('os').EOL;
        const crashLogPath = require('path').join(require('os').tmpdir(), 'jv-printer', 'logs', 'crash.log');
        require('fs').appendFileSync(crashLogPath, crashLine, 'utf8');
      } catch (_e) { /* melhor esforco */ }
    });

    info('Aplicacao pronta para uso', {
      metadata: { ambiente: app.isPackaged ? 'producao' : 'desenvolvimento' }
    });

    if (app.isPackaged && process.platform === 'win32'
      && /\\Program Files( \(x86\))?\\/i.test(process.execPath)) {
      setTimeout(() => {
        offerPerUserMigration({ app, dialog, toast }).catch((err) => {
          warn('Falha na oferta de migracao do instalador', {
            metadata: { error: err?.message || String(err) }
          });
        });
      }, 30 * 1000);
    }

    try { limparLogsAntigos(); } catch (e) { warn('Falha ao limpar logs antigos', { metadata: { error: e?.message || e } }); }
    setInterval(() => {
      try { limparLogsAntigos(); } catch (e) { warn('Falha ao limpar logs antigos', { metadata: { error: e?.message || e } }); }
    }, 6 * 60 * 60 * 1000);

    trayManager.init(
      path.join(__dirname, 'assets/icon.png'),
      {
        openPanel: () => createAppWindow(),
        togglePrinting,
        checkUpdates: handleUpdateCheck
      },
      app.getVersion(),
      {
        impressaoAtiva: () => printing && !isImpressaoPausadaPeloUsuario()
      }
    );

    rebuildTrayMenu();

    // v5.0: na 1ª abertura troca o token antigo (TOKEN_JV) pelo token deste computador.
    // Não segura nada: a impressão segue com o antigo até a troca dar certo.
    tokenDoComputador.iniciar({ aoPrecisarConectar: pedirConexao }).catch((err) => {
      warn('Falha na troca pelo token do computador', { metadata: { error: err?.message || String(err) } });
    });

    // v5.0: o motor do MyZap que a 4.x baixava sai depois do 1º minuto (sem disputar o disco
    // com a abertura e a 1ª impressão).
    setTimeout(() => {
      limparMyZap(app.getPath('userData')).catch((err) => {
        warn('Falha ao limpar o MyZap da 4.x', { metadata: { error: err?.message || String(err) } });
      });
    }, 60 * 1000);

    // v5.1: descobre como a impressora responde e retoma o que ficou guardado por falta de papel (antes de buscar pedido novo).
    try { guardaPapel.iniciar({ aoFaltar: avisarFaltaDePapel, aoVoltar: papelVoltou, aoAcabar: avisarPoucoPapel }); } catch (e) { warn('Falha ao iniciar o sensor de papel', { metadata: { error: e?.message || e } }); }

    // IMPRESSÃO: liga imediatamente se configurada.
    if (startPrintingIfConfigured('boot')) {
      toast('Servico de impressao iniciado');
    } else if (hasValidConfigImpressao() && isImpressaoPausadaPeloUsuario()) {
      info('Impressao pausada pelo usuario (persistido) — aguardando retomada manual');
    }

    // v4.1: heartbeat da impressao para a API (a cada 60 s, mesmo pausada).
    try { startPrintHeartbeat(); } catch (e) { warn('Falha ao iniciar heartbeat da impressao', { metadata: { error: e?.message || e } }); }
    // v4.2: vias travadas na fila do Windows (inclusive as de antes de abrir) vigiadas ate sair.
    try { startVigiaTardia(); } catch (e) { warn('Falha ao iniciar a vigia das vias travadas', { metadata: { error: e?.message || e } }); }

    const conexao = tokenDoComputador.estado();
    if (conexao.precisaConectar) {
      warn('Computador sem conexao com a API no startup', { metadata: { motivo: conexao.motivo } });
      toast('Conecte este computador ao sistema');
      abrirConectar();
    } else if (!store.get('printer')) {
      // Conectado mas SEM impressora: o painel abre direto na aba certa.
      createAppWindow('impressao');
    }

    scheduleAppUpdateChecks();
  });

  app.on('window-all-closed', (e) => e.preventDefault());

  app.on('before-quit', () => {
    silenciarPapel();
    guardaPapel.parar(); // o que ficou guardado está gravado: sai na próxima abertura
    try { stopPrintWatcher(); } catch (_e) { /* melhor esforco */ }
    try { stopPrintHeartbeat(); } catch (_e) { /* melhor esforco */ }
    try { stopVigiaTardia(); } catch (_e) { /* melhor esforco */ }

    if (appUpdateCheckTimer) {
      clearInterval(appUpdateCheckTimer);
      appUpdateCheckTimer = null;
    }
  });

  /* ── IPC ─────────────────────────────────────────────── */
  ipcMain.handle('settings:get', (_e, key) => (CHAVES_DA_TELA.has(key) ? store.get(key) : undefined));

  // ── Janela unica: visao composta em UMA chamada ──
  ipcMain.handle('app:getOverview', () => {
    let printingStatus = null;
    try { printingStatus = getPrintingStatus(); } catch (_e) { /* */ }
    return {
      appVersion: app.getVersion(),
      updater: (() => { try { return getUpdaterStatus(); } catch (_e) { return null; } })(),
      isPackaged: app.isPackaged,
      // v5.0: que credencial vale e se a tela Conectar é necessária (nunca o token)
      conexao: tokenDoComputador.estado(),
      // ── impressão ──
      printing: {
        ...(printingStatus || {}),
        rodando: printing,
        pausadoPeloUsuario: isImpressaoPausadaPeloUsuario(),
        impressora: String(store.get('printer') || ''),
        larguraPapelMm: Number(store.get('printer_paper_mm')) || null,
        configurada: hasValidConfigImpressao()
      },
      papel: guardaPapel.estado()
    };
  });

  ipcMain.handle('app:togglePrinting', () => {
    togglePrinting();
    return { pausado: isImpressaoPausadaPeloUsuario() };
  });

  // Grava a impressora padrao e liga o servico na hora se ficou completo.
  // Largura do papel (58/80mm) — '' = automatica (default do driver, modo
  // historico do campo). Necessaria em drivers com DEVMODE quebrado (MPT-II).
  ipcMain.handle('printers:setPaperWidth', (_e, mm) => {
    const valor = [58, 80].includes(Number(mm)) ? Number(mm) : '';
    store.set('printer_paper_mm', valor);
    info('Largura de papel configurada', { metadata: { printer_paper_mm: valor } });
    return { status: 'success', printer_paper_mm: valor };
  });

  ipcMain.handle('printers:setDefault', (_e, printerName) => {
    const nome = String(printerName || '').trim();
    const antiga = String(store.get('printer') || '');
    store.set('printer', nome);
    info('Impressora padrao definida pelo usuario', { metadata: { printer: nome } });
    if (nome) {
      guardaPapel.trocarImpressora(antiga, nome); // v5.1: o que esperava papel na antiga sai na nova
      startPrintingIfConfigured('printer_saved');
      sensorPapel.descobrir(nome).catch(() => {});
    }
    return { status: 'success', printer: nome };
  });

  // ── papel (v5.1) ──
  ipcMain.handle('papel:testar', (_e, cenario) => testarPapel(cenario));
  ipcMain.handle('papel:usar', (_e, sim) => sensorPapel.usar(String(store.get('printer') || ''), sim === true));
  ipcMain.handle('papel:imprimirAssimMesmo', () => guardaPapel.imprimirAssimMesmo());
  ipcMain.handle('papel:silenciar', () => silenciarPapel());

  // Teste fisico de 1 clique — usa EXATAMENTE o mesmo caminho da producao
  // (imprimirHtml), na impressora padrao configurada.
  ipcMain.handle('printers:test', async () => {
    const printerName = String(store.get('printer') || '').trim();
    if (!printerName) {
      return { status: 'error', message: 'Escolha e salve uma impressora antes do teste.' };
    }
    const agora = new Date().toLocaleString('pt-BR');
    const html = `<div style="font-family:monospace;text-align:center">
      <h2>JV PRINTER</h2>
      <p>Teste de impressao</p>
      <hr>
      <p>${agora}</p>
      <p>Impressora: ${printerName}</p>
      <hr>
      <p>Se voce esta lendo isto,<br>a impressao esta funcionando.</p>
    </div>`;
    const soltarVez = await sensorPapel.pegar(); // v5.1: ninguém pergunta do papel enquanto imprime
    try {
      const resultado = await imprimirHTML({ msg: html, printerName, paperWidthMm: Number(store.get('printer_paper_mm')) || null });
      return { status: 'success', message: `Teste enviado (job ${resultado.jobId}).` };
    } catch (err) {
      return { status: 'error', message: `Falha no teste: ${err?.message || err}` };
    } finally { soltarVez(); }
  });

  ipcMain.handle('app:checkUpdates', async () => {
    handleUpdateCheck();
    return {
      status: 'success',
      message: app.isPackaged
        ? 'Buscando atualizacao... se houver, o app baixa e instala sozinho.'
        : 'Atualizacao automatica so funciona na versao instalada (.exe).'
    };
  });

  // v5.0 — tela Conectar: usuário e senha do sistema → token deste computador.
  // A senha só passa por aqui: não fica guardada nem vai para log.
  ipcMain.handle('conexao:entrar', async (_e, dados) => {
    const resultado = await tokenDoComputador.entrar(dados || {});
    if (resultado.ok) {
      startPrintingIfConfigured('conectado');
    }
    return resultado;
  });

  ipcMain.handle('app:openLogViewer', () => { openLogViewer(); return { status: 'success' }; });
  ipcMain.handle('app:openLogsFolder', () => { abrirPastaLogs(); return { status: 'success' }; });
  ipcMain.handle('app:openAjudaArquivo', () => {
    try {
      const caminho = criarArquivoAjuda();
      if (caminho) shell.openPath(caminho);
      return { status: 'success' };
    } catch (e) {
      return { status: 'error', message: e?.message || String(e) };
    }
  });

  ipcMain.handle('app:getDiagnostics', async () => {
    const linhas = [];
    const add = (k, v) => linhas.push(`${k}: ${v}`);
    try {
      add('JV Printer', `v${app.getVersion()}${app.isPackaged ? '' : ' (dev)'}`);
      add('Windows', `${process.platform} ${require('os').release()}`);
      add('Data', new Date().toISOString());
      add('Empresa', String(store.get('idempresa') || '(nao configurada)'));
      add('API', String(store.get('apiUrl') || '(nao configurada)'));
      add('Computador', tokenDoComputador.maquina());
      const cx = tokenDoComputador.estado();
      add('Conexao', cx.precisaConectar
        ? `precisa conectar (${cx.motivo})`
        : (cx.tipo === 'computador' ? 'token do computador' : 'token antigo (troca automatica pendente)'));
      const pr = getPrintingStatus();
      add('Impressora', String(store.get('printer') || '(nao configurada)'));
      add('Impressao', isImpressaoPausadaPeloUsuario() ? 'PAUSADA pelo usuario' : (printing ? 'ativa' : 'parada'));
      add('Impressoes hoje', String(pr?.impressoesHoje ?? 0));
      if (pr?.ultimaImpressaoEm) add('Ultima impressao', `${pr.ultimaImpressaoEm} (ticket ${pr.ultimoTicketRef ?? '?'})`);
      if (pr?.ultimoErroImpressao) add('Ultimo erro de impressao', `${pr.ultimoErroImpressao.erro} (${pr.ultimoErroImpressao.em})`);
      const pa = guardaPapel.estado();
      add('Sensor de papel', pa.lingua ? `${pa.sensor} / ${pa.canal.tipo} ${pa.canal.porta} / ${pa.lingua} / ${pa.confiavel && !pa.ignorado ? 'em uso' : 'fora de uso'} / agora: ${pa.papel || '?'}` : 'a impressora nao responde');
      if (pa.esperando) add('Cupons esperando papel', String(pa.esperando));
      const up = getUpdaterStatus();
      add('Update do app', `${up?.phase || 'idle'}${up?.percent ? ` ${up.percent}%` : ''}${up?.detail ? ` ${up.detail}` : ''}`);
    } catch (err) {
      linhas.push(`(diagnostico parcial: ${err?.message || err})`);
    }
    return linhas.join('\n');
  });

  registerPrinterHandlers(ipcMain);

  process.on('uncaughtException', (err) => {
    const fsCrash = require('fs');
    const osCrash = require('os');
    const crashDir = require('path').join(osCrash.tmpdir(), 'jv-printer', 'logs');
    try {
      if (!fsCrash.existsSync(crashDir)) fsCrash.mkdirSync(crashDir, { recursive: true });
      const crashLine = JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'CRASH',
        type: 'uncaughtException',
        message: err?.message || String(err),
        stack: err?.stack || 'sem stack',
        pid: process.pid
      }) + osCrash.EOL;
      fsCrash.appendFileSync(require('path').join(crashDir, 'crash.log'), crashLine, 'utf8');
    } catch (_e) { /* melhor esforco */ }

    error('uncaughtException', {
      metadata: { error: err, stack: err?.stack }
    });
  });

  process.on('unhandledRejection', (reason) => {
    const fsCrash = require('fs');
    const osCrash = require('os');
    const crashDir = require('path').join(osCrash.tmpdir(), 'jv-printer', 'logs');
    try {
      if (!fsCrash.existsSync(crashDir)) fsCrash.mkdirSync(crashDir, { recursive: true });
      const crashLine = JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'CRASH',
        type: 'unhandledRejection',
        message: reason?.message || String(reason),
        stack: reason?.stack || 'sem stack',
        pid: process.pid
      }) + osCrash.EOL;
      fsCrash.appendFileSync(require('path').join(crashDir, 'crash.log'), crashLine, 'utf8');
    } catch (_e) { /* melhor esforco */ }

    error('unhandledRejection', {
      metadata: { error: reason, stack: reason?.stack }
    });
  });

  process.on('exit', (code) => {
    const fsCrash = require('fs');
    const osCrash = require('os');
    const crashDir = require('path').join(osCrash.tmpdir(), 'jv-printer', 'logs');
    try {
      if (!fsCrash.existsSync(crashDir)) fsCrash.mkdirSync(crashDir, { recursive: true });
      const exitLine = JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'EXIT',
        type: 'process_exit',
        code,
        pid: process.pid
      }) + osCrash.EOL;
      fsCrash.appendFileSync(require('path').join(crashDir, 'crash.log'), exitLine, 'utf8');
    } catch (_e) { /* melhor esforco */ }
  });
}
