const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // só chaves sem segredo (lista no main.js)
  getStore: (key) => ipcRenderer.invoke('settings:get', key),

  // ── Janela unica ──
  getOverview: () => ipcRenderer.invoke('app:getOverview'),
  checkUpdates: () => ipcRenderer.invoke('app:checkUpdates'),
  openLogViewer: () => ipcRenderer.invoke('app:openLogViewer'),
  openLogsFolder: () => ipcRenderer.invoke('app:openLogsFolder'),
  getDiagnostics: () => ipcRenderer.invoke('app:getDiagnostics'),
  onGotoTab: (fn) => ipcRenderer.on('app:goto-tab', (_e, tab) => fn(tab)),

  // ── impressao (v4) ──
  getPrinters: () => ipcRenderer.invoke('printers:list'),
  setDefaultPrinter: (nome) => ipcRenderer.invoke('printers:setDefault', nome),
  setPaperWidth: (mm) => ipcRenderer.invoke('printers:setPaperWidth', mm),
  testPrint: () => ipcRenderer.invoke('printers:test'),
  togglePrinting: () => ipcRenderer.invoke('app:togglePrinting'),
  openAjudaArquivo: () => ipcRenderer.invoke('app:openAjudaArquivo'),

  // ── papel (v5.1) ──
  testarPapel: (cenario) => ipcRenderer.invoke('papel:testar', cenario),
  usarSensorPapel: (sim) => ipcRenderer.invoke('papel:usar', sim),
  imprimirAssimMesmo: () => ipcRenderer.invoke('papel:imprimirAssimMesmo'),
  silenciarPapel: () => ipcRenderer.invoke('papel:silenciar'),

  // ── tela Conectar (v5.0): usuário e senha do sistema → token deste computador ──
  conectar: (nome, senha) => ipcRenderer.invoke('conexao:entrar', { nome, senha })
});
