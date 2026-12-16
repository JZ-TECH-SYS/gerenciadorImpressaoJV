// v5.0 — token do computador (core/api/tokenDoComputador.js) — Node puro, sem Electron nem rede:
//   npm test   (node --test test/*.test.js)
// fetch e safeStorage são dublês; nada sai para a API de verdade.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// O logger grava em os.tmpdir(): isola tudo num diretório descartável.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-printer-test-'));
process.env.TMPDIR = TMP;
process.env.TMP = TMP;
process.env.TEMP = TMP;
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

// safeStorage falso: "cifra" invertendo o texto, com uma marca para reconhecer lixo.
let cofreDisponivel = true;
const safeStorage = {
  isEncryptionAvailable: () => cofreDisponivel,
  encryptString: (s) => Buffer.from(`cofre:${[...s].reverse().join('')}`),
  decryptString: (b) => {
    const s = b.toString();
    if (!s.startsWith('cofre:')) throw new Error('Error while decrypting the ciphertext');
    return [...s.slice(6)].reverse().join('');
  },
};

const storeData = {};
const stub = (nome, exports) => {
  const arquivo = require.resolve(nome);
  require.cache[arquivo] = { id: arquivo, filename: arquivo, loaded: true, exports };
};
stub('electron', { safeStorage });
stub('electron-store', class {
  get(k) { return storeData[k]; }
  set(k, v) { if (typeof k === 'object') Object.assign(storeData, k); else storeData[k] = v; }
  delete(k) { delete storeData[k]; }
  get store() { return storeData; }
});

// Cada teste começa com o config.json que quiser e módulos novos (estado em memória zerado).
const MODULOS = ['../core/api/tokenDoComputador', '../core/api/consultarTickets', '../core/impressora/confirmacao'];
function carregar(config = {}) {
  Object.keys(storeData).forEach((k) => delete storeData[k]);
  Object.assign(storeData, JSON.parse(JSON.stringify(config)));
  MODULOS.forEach((m) => delete require.cache[require.resolve(m)]);
  return {
    tdc: require('../core/api/tokenDoComputador'),
    consultarTickets: require('../core/api/consultarTickets'),
    confirmacao: require('../core/impressora/confirmacao'),
  };
}

const fetchOriginal = global.fetch;
test.afterEach(() => { global.fetch = fetchOriginal; });

/** fetch falso: `responder(chamada)` devolve { status, body, headers } ou um Error (rede caída). */
function falsoFetch(responder) {
  const chamadas = [];
  global.fetch = async (url, opts = {}) => {
    const chamada = { url, opts, auth: opts.headers?.Authorization, corpo: opts.body ? JSON.parse(opts.body) : null };
    chamadas.push(chamada);
    const r = await responder(chamada);
    if (r instanceof Error) throw r;
    const { status = 200, body = {}, headers = {} } = r || {};
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    };
  };
  return chamadas;
}

const esvaziar = async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); };
const esperar = async (cond) => {
  for (let i = 0; i < 200 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), 'a condição não chegou a tempo');
};

const API = 'https://api.test/';
const DA_4X = { apiUrl: API, idempresa: '3', apiToken: 'TOKEN_JV_ANTIGO', printer: 'EPSON TM-T20' };
const TOKEN = `jvp_${'a1'.repeat(32)}`;
const NOVO = `jvp_${'b2'.repeat(32)}`;
const COM_TOKEN = { apiUrl: API, idempresa: '3', token_computador: { cifrado: false, valor: TOKEN } };
const VAZIO = { tickets: [], idprint: null, confirmar: false, cmd: null };
const VIA = {
  impressora: 'EPSON TM-T20', documento: 'jv-1-1', visto_na_fila: true, job_status: 'Printed',
  resultado: 'impresso', etapa: null, erro: null, confirmacao: 'fila_windows', ms: 900,
};

// ── registrar (4.x → 5.0 sem ninguém digitar nada) ─────────────────
test('registrar: troca com sucesso guarda o token cifrado e apaga o apiToken', async () => {
  const { tdc } = carregar(DA_4X);
  const chamadas = falsoFetch(() => ({ body: { result: { token: TOKEN, idempresa: 3 }, error: false } }));

  assert.equal(await tdc.registrar(), 'ok');
  const [c] = chamadas;
  assert.equal(c.url, `${API}impressao/dispositivo/registrar`);
  assert.equal(c.opts.method, 'POST');
  assert.equal(c.auth, 'Bearer TOKEN_JV_ANTIGO');
  assert.equal(c.opts.headers['X-JV-Maquina'], tdc.maquina());
  assert.deepEqual(c.corpo, { idempresa: 3 });

  assert.equal(storeData.apiToken, undefined, 'o TOKEN_JV sai do computador');
  assert.equal(storeData.token_computador.cifrado, true);
  assert.ok(!JSON.stringify(storeData).includes(TOKEN), 'token em claro no config.json');
  assert.equal(tdc.credencial().token, TOKEN);
  assert.equal(tdc.credencial().tipo, 'computador');
  assert.equal(tdc.estado().precisaConectar, false);

  assert.equal(await tdc.registrar(), 'nada', 'com token guardado não troca de novo');
  assert.equal(chamadas.length, 1);
});

test('registrar: rede caída ou 5xx mantém o token antigo e tenta de novo em 10 min', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { tdc } = carregar(DA_4X);
  let resposta = new TypeError('fetch failed');
  const chamadas = falsoFetch(() => resposta);

  assert.equal(await tdc.registrar(), 'depois');
  assert.equal(storeData.apiToken, 'TOKEN_JV_ANTIGO');
  assert.equal(tdc.credencial().tipo, 'antigo', 'segue imprimindo com o antigo');
  assert.equal(tdc.estado().precisaConectar, false, 'falha de rede não pede login');

  resposta = { status: 503 };
  t.mock.timers.tick(10 * 60 * 1000 - 1);
  await esvaziar();
  assert.equal(chamadas.length, 1, 'antes dos 10 min não tenta');
  t.mock.timers.tick(1);
  await esvaziar();
  assert.equal(chamadas.length, 2, 'tentou de novo aos 10 min');
  assert.equal(storeData.apiToken, 'TOKEN_JV_ANTIGO', '503 também mantém o antigo');

  resposta = { body: { result: { token: TOKEN } } };
  t.mock.timers.tick(10 * 60 * 1000);
  await esvaziar();
  assert.equal(chamadas.length, 3);
  assert.equal(tdc.credencial().tipo, 'computador');
  assert.equal(storeData.apiToken, undefined);
});

test('registrar: 409 pede a tela Conectar e a impressão segue com o antigo; 401 idem', async () => {
  const { tdc } = carregar(DA_4X);
  let pedidos = 0;
  let status = 409;
  const chamadas = falsoFetch(() => ({ status, body: { result: '', error: 'Entre com usuário e senha.' } }));

  assert.equal(await tdc.iniciar({ aoPrecisarConectar: () => { pedidos += 1; } }), 'conectar');
  assert.equal(pedidos, 1);
  assert.deepEqual(tdc.estado(), { tipo: 'antigo', idempresa: 3, precisaConectar: true, motivo: 'registro_recusado' });
  assert.equal(storeData.apiToken, 'TOKEN_JV_ANTIGO');
  assert.equal(tdc.credencial().token, 'TOKEN_JV_ANTIGO');

  status = 401;
  assert.equal(await tdc.registrar(), 'conectar');
  assert.equal(pedidos, 1, 'a tela abre uma vez só');
  assert.equal(chamadas.length, 2);
});

test('troca interrompida no meio (os dois tokens no config): vale o do computador e o antigo sai na abertura', async () => {
  const { tdc } = carregar({ ...COM_TOKEN, apiToken: 'TOKEN_JV_ANTIGO' });
  const chamadas = falsoFetch(() => ({}));
  assert.equal(tdc.credencial().token, TOKEN);
  assert.equal(tdc.credencial().tipo, 'computador');
  assert.equal(await tdc.iniciar(), 'nada');
  assert.equal(storeData.apiToken, undefined);
  assert.equal(chamadas.length, 0);
});

test('registrar: sem apiToken (instalação nova) não chama a API e pede Conectar', async () => {
  const { tdc } = carregar({});
  const chamadas = falsoFetch(() => ({}));
  assert.equal(await tdc.registrar(), 'nada');
  assert.equal(chamadas.length, 0);
  assert.deepEqual(tdc.estado(), { tipo: null, idempresa: null, precisaConectar: true, motivo: 'sem_credencial' });
});

// ── o header certo em cada estado ──────────────────────────────────
test('header: antes da troca vai o token antigo; depois, o do computador em fila, resultado, heartbeat e logs', async (t) => {
  const { tdc, consultarTickets, confirmacao } = carregar(DA_4X);
  t.after(() => confirmacao.stopHeartbeat());
  const chamadas = falsoFetch((c) => (c.url.endsWith('dispositivo/registrar')
    ? { body: { result: { token: TOKEN } } }
    : { body: { result: { texto: false } } }));

  assert.deepEqual(await consultarTickets(), VAZIO);
  await confirmacao.enviarResultado(118924, [VIA]);
  assert.deepEqual(chamadas.map((c) => c.auth), ['Bearer TOKEN_JV_ANTIGO', 'Bearer TOKEN_JV_ANTIGO']);
  assert.equal(chamadas[0].url, `${API}cronImpressaoDiretav3/3`);

  await tdc.registrar();
  const depois = chamadas.length;
  await consultarTickets();
  await confirmacao.enviarResultado(118925, [VIA]);
  confirmacao.startHeartbeat();
  confirmacao.enviarLogs();
  await esperar(() => ['impressao/heartbeat', 'impressao/logs'].every((r) => chamadas.some((c) => c.url.endsWith(r))));

  const novas = chamadas.slice(depois);
  assert.deepEqual(novas.map((c) => c.url.replace(API, '')).sort(),
    ['cronImpressaoDiretav3/3', 'impressao/heartbeat', 'impressao/logs', 'impressao/resultado']);
  assert.ok(novas.every((c) => c.auth === `Bearer ${TOKEN}`), novas.map((c) => c.auth).join(', '));
  assert.ok(novas.filter((c) => c.corpo).every((c) => c.corpo.idempresa === 3 && c.corpo.maquina === tdc.maquina()));
});

// ── troca dos 30 dias ──────────────────────────────────────────────
test('heartbeat com novo_token: troca o guardado e a chamada seguinte já usa o novo', async (t) => {
  const { tdc, consultarTickets, confirmacao } = carregar(COM_TOKEN);
  t.after(() => confirmacao.stopHeartbeat());
  const chamadas = falsoFetch((c) => (c.url.endsWith('impressao/heartbeat')
    ? { body: { result: { ok: true, novo_token: NOVO }, error: false } }
    : { body: { result: { texto: false } } }));

  confirmacao.startHeartbeat();
  await esperar(() => tdc.credencial().token === NOVO);
  assert.equal(chamadas[0].auth, `Bearer ${TOKEN}`, 'o heartbeat foi com o token velho');
  assert.equal(storeData.token_computador.cifrado, true);
  assert.ok(!JSON.stringify(storeData).includes(NOVO), 'token em claro no config.json');

  await consultarTickets();
  assert.equal(chamadas.at(-1).auth, `Bearer ${NOVO}`);
});

test('heartbeat sem novo_token (ou corpo estranho) não mexe no token', async () => {
  const { tdc } = carregar(COM_TOKEN);
  const res = (body) => ({ json: async () => body });
  assert.equal(await tdc.trocarSeVeioNovo(res({ result: { ok: true }, error: false })), false);
  assert.equal(await tdc.trocarSeVeioNovo(res({ result: { novo_token: '' } })), false);
  assert.equal(await tdc.trocarSeVeioNovo({ json: async () => { throw new SyntaxError('html'); } }), false);
  assert.equal(await tdc.trocarSeVeioNovo({ ok: true, status: 200 }), false); // resposta sem corpo
  assert.equal(tdc.credencial().token, TOKEN);
});

// ── 401 com o token do computador ──────────────────────────────────
test('401 com o token do computador: tela Conectar, fila 1 vez por minuto, nada local apagado; 2xx volta', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16, 15) });
  const vigiadas = [{ idprint: 128081, desde: 1, vias: [{ impressora: 'MPT-II', documento: 'jv-128081-1', saiu_em: null }] }];
  const { tdc, consultarTickets } = carregar({ ...COM_TOKEN, impressao_tardios: vigiadas });
  let pedidos = 0;
  let status = 401;
  const chamadas = falsoFetch(() => ({ status, body: status === 401
    ? { result: 'Token do gerenciador de impressão ausente ou inválido.', error: true }
    : { result: { texto: false } } }));
  assert.equal(await tdc.iniciar({ aoPrecisarConectar: () => { pedidos += 1; } }), 'nada');

  assert.deepEqual(await consultarTickets(), VAZIO);
  assert.equal(pedidos, 1);
  assert.equal(tdc.estado().motivo, 'token_recusado');
  assert.ok(storeData.token_recusado_em, 'o fato fica guardado');
  assert.equal(storeData.token_computador.valor, TOKEN, 'o token não é apagado');
  assert.deepEqual(storeData.impressao_tardios, vigiadas, 'a fila local fica');

  // reiniciar o app não esquece
  assert.equal(carregar({ ...storeData }).tdc.estado().motivo, 'token_recusado');
  const app = carregar({ ...storeData });

  await app.consultarTickets();
  assert.equal(chamadas.length, 2, 'na abertura confere uma vez');
  await app.consultarTickets();
  await app.consultarTickets();
  assert.equal(chamadas.length, 2, 'recusada: não martela a fila');

  status = 200;
  t.mock.timers.tick(60 * 1000);
  await app.consultarTickets();
  assert.equal(chamadas.length, 3, 'um minuto depois tenta de novo');
  assert.equal(app.tdc.estado().precisaConectar, false, 'voltou a aceitar: some a tela Conectar');
  assert.equal(storeData.token_recusado_em, undefined);
  await app.consultarTickets();
  assert.equal(chamadas.length, 4, 'e a fila volta ao ritmo normal');
});

test('Vaqueiro: 401 do heartbeat com o token antigo não pede Conectar (a fila dela imprime pela exceção)', async (t) => {
  const { tdc, consultarTickets, confirmacao } = carregar({ apiUrl: API, idempresa: '8', apiToken: 'TOKEN_ERRADO' });
  t.after(() => confirmacao.stopHeartbeat());
  const chamadas = falsoFetch((c) => (c.url.endsWith('impressao/heartbeat')
    ? { status: 401, body: { result: '', error: 'Token do gerenciador de impressão ausente ou inválido.' } }
    : { body: { result: { texto: false } } }));

  confirmacao.startHeartbeat();
  await esperar(() => chamadas.some((c) => c.url.endsWith('impressao/heartbeat')));
  await consultarTickets();
  await consultarTickets();
  assert.equal(tdc.estado().precisaConectar, false);
  assert.equal(chamadas.filter((c) => c.url.includes('cronImpressao')).length, 2, 'fila no ritmo normal');
});

// ── tela Conectar ──────────────────────────────────────────────────
test('entrar: guarda token, empresa e o endereço padrão; a senha não fica em lugar nenhum', async () => {
  const { tdc } = carregar({ printer: 'EPSON TM-T20' }); // instalação nova
  assert.equal(tdc.estado().motivo, 'sem_credencial');
  const chamadas = falsoFetch(() => ({ body: { result: { token: TOKEN, idempresa: 12 }, error: false } }));

  assert.deepEqual(await tdc.entrar({ nome: ' caixa ', senha: 'Segredo#123' }), { ok: true, idempresa: 12 });
  const [c] = chamadas;
  assert.equal(c.url, 'https://api-clickexpress.jztech.com.br/public/impressao/dispositivo/entrar');
  assert.equal(c.auth, undefined);
  assert.deepEqual(c.corpo, { nome: 'caixa', senha: 'Segredo#123', maquina: tdc.maquina() });

  assert.equal(storeData.idempresa, '12');
  assert.equal(storeData.apiUrl, 'https://api-clickexpress.jztech.com.br/public/');
  assert.ok(!JSON.stringify(storeData).includes('Segredo#123'), 'senha no config.json');
  assert.deepEqual(tdc.estado(), { tipo: 'computador', idempresa: 12, precisaConectar: false, motivo: null });
});

test('entrar: com endereço no config usa ele; sucesso também tira o apiToken e desfaz a recusa', async () => {
  const { tdc } = carregar({ ...DA_4X, token_recusado_em: '2026-12-16T15:00:00.000Z' });
  const chamadas = falsoFetch(() => ({ body: { result: { token: TOKEN, idempresa: 3 } } }));
  assert.equal((await tdc.entrar({ nome: 'gerente', senha: 'x' })).ok, true);
  assert.equal(chamadas[0].url, `${API}impressao/dispositivo/entrar`);
  assert.equal(storeData.apiToken, undefined);
  assert.equal(storeData.token_recusado_em, undefined);
  assert.equal(tdc.estado().precisaConectar, false);
});

test('entrar: mensagens claras para senha errada, muitas tentativas (429) e sem internet', async () => {
  const { tdc } = carregar({ apiUrl: API });
  const entrar = () => tdc.entrar({ nome: 'caixa', senha: 'SenhaErrada#9' });

  falsoFetch(() => ({ status: 400, body: { result: '', error: 'Nome e/ou senha não conferem' } }));
  assert.deepEqual(await entrar(), { ok: false, mensagem: 'Usuário ou senha não conferem. Use o mesmo usuário e a mesma senha do sistema.' });

  falsoFetch(() => ({ status: 429, headers: { 'retry-after': '900' }, body: { result: 'Muitas tentativas', error: true } }));
  assert.equal((await entrar()).mensagem, 'Muitas tentativas seguidas. Espere 15 minutos e tente de novo.');
  falsoFetch(() => ({ status: 429 }));
  assert.equal((await entrar()).mensagem, 'Muitas tentativas seguidas. Espere 1 minuto e tente de novo.');

  falsoFetch(() => new TypeError('fetch failed'));
  assert.match((await entrar()).mensagem, /^Sem conexão com o sistema/);
  falsoFetch(() => ({ status: 502 }));
  assert.match((await entrar()).mensagem, /não respondeu agora \(erro 502\)/);
  falsoFetch(() => ({ status: 404 }));
  assert.match((await entrar()).mensagem, /ainda não aceita esta conexão/);

  const chamadas = falsoFetch(() => ({}));
  assert.deepEqual(await tdc.entrar({ nome: 'caixa', senha: '' }), { ok: false, mensagem: 'Informe o usuário e a senha.' });
  assert.equal(chamadas.length, 0);
  assert.equal(storeData.token_computador, undefined, 'nada guardado');
});

// ── cofre e token ilegível ─────────────────────────────────────────
test('safeStorage indisponível: guarda o token mesmo assim (sem cifra) e continua funcionando', async (t) => {
  cofreDisponivel = false;
  t.after(() => { cofreDisponivel = true; });
  const { tdc } = carregar(DA_4X);
  falsoFetch(() => ({ body: { result: { token: TOKEN } } }));
  assert.equal(await tdc.registrar(), 'ok');
  assert.deepEqual(storeData.token_computador, { cifrado: false, valor: TOKEN });
  assert.equal(tdc.credencial().token, TOKEN);
  assert.equal(storeData.apiToken, undefined);
});

test('token ilegível (config.json de outro usuário do Windows): tela Conectar, e a fila não é chamada', async () => {
  const { tdc, consultarTickets } = carregar({ apiUrl: API, idempresa: '3', token_computador: { cifrado: true, valor: Buffer.from('lixo').toString('base64') } });
  const chamadas = falsoFetch(() => ({}));
  assert.equal(tdc.credencial(), null);
  assert.equal(tdc.estado().motivo, 'sem_credencial');
  assert.deepEqual(await consultarTickets(), VAZIO);
  assert.equal(chamadas.length, 0);
});

// ── nada de token nem senha nos logs ───────────────────────────────
test('logs sob comando: token no meio de um texto sai mascarado', () => {
  const { confirmacao } = carregar({});
  const linha = JSON.stringify({
    level: 'warn', message: `falhou: Authorization: Bearer ${TOKEN}`, metadata: { erro: `valor ${NOVO} inválido`, apiToken: 'x' },
  });
  const limpa = confirmacao.sanitizarLinha(linha);
  assert.ok(!limpa.includes(TOKEN.slice(4)) && !limpa.includes(NOVO.slice(4)), limpa);
  assert.match(limpa, /Bearer \*\*\*/);
  assert.match(limpa, /jvp_\*\*\*/);
  assert.ok(!limpa.includes('apiToken'));
});

test('nenhum log local leva o token ou a senha', async () => {
  await new Promise((r) => setTimeout(r, 100)); // o logger grava assíncrono
  const dir = path.join(TMP, 'jv-printer', 'logs');
  const texto = fs.readdirSync(dir).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('\n');
  assert.ok(texto.includes('tokenDoComputador'), 'os testes deviam ter gerado log do token');
  for (const segredo of [TOKEN, NOVO, 'TOKEN_JV_ANTIGO', 'Segredo#123', 'SenhaErrada#9']) {
    assert.ok(!texto.includes(segredo), `log com ${segredo}`);
  }
});
