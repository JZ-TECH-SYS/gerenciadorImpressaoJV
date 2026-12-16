// core/api/tokenDoComputador.js
// v5.0 — token do computador. Cada computador tem o próprio token ("jvp_…"), que só vale para a fila, o
// resultado, o heartbeat e os logs da loja e do computador dele (plano no ClickExpress:
// docs/seguranca/plano-gerenciador-5-token-do-computador.md). É o ÚNICO módulo que conhece esse contrato
// (registrar, entrar, novo_token, 401/409) e onde o token mora: cifrado pelo safeStorage (DPAPI no Windows)
// dentro do electron-store. O token e a senha nunca vão para log.
//
//   token do computador guardado          → toda chamada à API usa ele;
//   só o apiToken antigo (o TOKEN_JV)     → usa o antigo e troca pelo registrar (falhou: de novo em 10 min);
//   registrar 409/401, 401 com o token do computador ou nada guardado → tela Conectar (usuário e senha).
const os = require('os');
const { safeStorage } = require('electron');
const Store = require('electron-store');
const { info, warn } = require('../utils/printerLogger');
const { version: VERSAO } = require('../../package.json');

const store = new Store();
const CHAVE = 'token_computador'; // { cifrado, valor }: valor em base64 quando cifrado
const CHAVE_RECUSA = 'token_recusado_em'; // a API recusou a credencial (401): tela Conectar
// Instalação nova não tem endereço: o da API de produção do ClickExpress (o mesmo da 4.x configurada).
const API_PADRAO = 'https://api-clickexpress.jztech.com.br/public/';
const TENTAR_DE_NOVO_MS = 10 * 60 * 1000;
// Fila recusada: 1 consulta por minuto, não 2 por segundo (cada recusa vira uma linha de log no servidor).
const CONSULTA_RECUSADA_MS = 60 * 1000;
const TIMEOUT_MS = 15000;
const AREA = { area: 'tokenDoComputador' };

/**
 * Nome da máquina: o MESMO valor vai no header do poll e nos POSTs (a API casa
 * a máquina pelos dois, e o token vale só para ela). Header HTTP só aceita ASCII —
 * um caractere fora disso derrubaria o poll inteiro —, então tira acento e troca
 * o resto por '?'.
 */
function maquina() {
  return String(os.hostname() || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '?')
    .slice(0, 80);
}

let lido = null; // { valor, token }: o decifrado do valor guardado
let avisouIlegivel = false;
let registroRecusado = false; // o registrar respondeu 409/401 nesta abertura
let timerRegistro = null;
let ultimaConsultaRecusada = 0;
let aoPrecisarConectar = () => {};

const comBarra = (url) => (url.endsWith('/') ? url : `${url}/`);

async function lerJson(res) {
  try {
    return await res.json();
  } catch (_e) {
    return null;
  }
}

// O contrato é {result: {token}}; aceita também o token solto na raiz.
function tokenDaResposta(corpo) {
  const token = corpo?.result?.token ?? corpo?.token;
  return typeof token === 'string' && token.trim() ? token.trim() : null;
}

function avisar() {
  try {
    aoPrecisarConectar();
  } catch (e) {
    warn('Falha ao abrir a tela Conectar', { metadata: { ...AREA, error: e?.message || String(e) } });
  }
}

function tokenGuardado() {
  const salvo = store.get(CHAVE);
  if (!salvo || typeof salvo.valor !== 'string' || !salvo.valor) return null;
  if (lido && lido.valor === salvo.valor) return lido.token;
  try {
    const token = salvo.cifrado ? safeStorage.decryptString(Buffer.from(salvo.valor, 'base64')) : salvo.valor;
    lido = { valor: salvo.valor, token };
    return token;
  } catch (e) {
    // config de outro computador ou de outro usuário do Windows: só o login resolve
    if (!avisouIlegivel) {
      warn('Token do computador ilegível neste usuário do Windows: tela Conectar', {
        metadata: { ...AREA, error: e?.message || String(e) },
      });
    }
    avisouIlegivel = true;
    return null;
  }
}

/** Guarda o token do computador e tira o TOKEN_JV deste computador. */
function salvarToken(token) {
  const cifrar = Boolean(safeStorage?.isEncryptionAvailable?.());
  if (!cifrar) warn('Cofre do Windows (safeStorage) indisponível: o token do computador foi guardado sem cifra', { metadata: AREA });
  const valor = cifrar ? safeStorage.encryptString(token).toString('base64') : token;
  store.set(CHAVE, { cifrado: cifrar, valor });
  store.delete('apiToken');
  store.delete(CHAVE_RECUSA);
  lido = { valor, token };
  registroRecusado = false;
  avisouIlegivel = false;
}

/**
 * Credencial de cada chamada à API (fila, resultado, heartbeat, logs): o token do computador quando
 * existe, senão o apiToken antigo. null = falta endereço, empresa ou token.
 * @returns {{ apiUrl: string, idempresa: number, token: string, tipo: 'computador'|'antigo' }|null}
 */
function credencial() {
  const apiUrl = String(store.get('apiUrl') || '').trim();
  const idempresa = Number(store.get('idempresa'));
  const doComputador = tokenGuardado();
  const token = doComputador || String(store.get('apiToken') || '').trim();
  if (!apiUrl || !idempresa || !token) return null;
  return { apiUrl: comBarra(apiUrl), idempresa, token, tipo: doComputador ? 'computador' : 'antigo' };
}

/**
 * Toda resposta da API passa por aqui. 401 = credencial recusada: guarda o fato (vale depois de reiniciar),
 * pede a tela Conectar e a fila passa a 1 consulta por minuto. A fila local (vias vigiadas) não é tocada.
 * Um 2xx desfaz. Com o token antigo só a fila conta: fora dela a 4.2 já tomava 401 na Vaqueiro (que imprime
 * pela exceção da fila) e seguia imprimindo.
 */
function observar(status, tipo, fila = false) {
  if (!fila && tipo !== 'computador') return;
  if (status === 401) {
    ultimaConsultaRecusada = Date.now(); // a próxima consulta da fila só daqui a 1 minuto
    if (store.get(CHAVE_RECUSA)) return;
    store.set(CHAVE_RECUSA, new Date().toISOString());
    warn('A API recusou a credencial deste computador (401): tela Conectar', { metadata: { ...AREA, tipo, fila } });
    avisar();
  } else if (status >= 200 && status < 300 && store.get(CHAVE_RECUSA)) {
    store.delete(CHAVE_RECUSA);
    info('A API voltou a aceitar a credencial deste computador', { metadata: { ...AREA, tipo } });
  }
}

/** Com a credencial recusada, a fila é consultada só 1 vez por minuto (até voltar ou alguém conectar). */
function consultaLiberada(agora = Date.now()) {
  if (!store.get(CHAVE_RECUSA)) return true;
  if (agora - ultimaConsultaRecusada < CONSULTA_RECUSADA_MS) return false;
  ultimaConsultaRecusada = agora;
  return true;
}

/** Heartbeat: com o token do computador velho (30 dias) a resposta traz `novo_token`, e ele passa a valer. */
async function trocarSeVeioNovo(res) {
  const corpo = await lerJson(res);
  const novo = corpo?.result?.novo_token ?? corpo?.novo_token;
  if (typeof novo !== 'string' || !novo.trim()) return false;
  salvarToken(novo.trim());
  info('Token do computador trocado pelo heartbeat (troca dos 30 dias)', { metadata: AREA });
  return true;
}

/**
 * 4.x → 5.0 sem ninguém digitar nada: troca o TOKEN_JV guardado pelo token deste computador.
 * 200: guarda o novo e apaga o antigo. 409/401: só o login resolve (tela Conectar), e a impressão segue com o
 * antigo enquanto ele valer. Rede, 5xx ou qualquer outra resposta: segue com o antigo e tenta de novo em 10 min.
 * @returns {Promise<'ok'|'conectar'|'depois'|'nada'>}
 */
async function registrar() {
  clearTimeout(timerRegistro);
  timerRegistro = null;
  const antigo = String(store.get('apiToken') || '').trim();
  const apiUrl = String(store.get('apiUrl') || '').trim();
  const idempresa = Number(store.get('idempresa'));
  if (tokenGuardado() || !antigo || !apiUrl || !idempresa) return 'nada';

  let res = null;
  let token = null;
  let falha = null;
  try {
    res = await fetch(`${comBarra(apiUrl)}impressao/dispositivo/registrar`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${antigo}`,
        'X-JV-Maquina': maquina(),
        'X-JV-Versao': VERSAO,
      },
      body: JSON.stringify({ idempresa }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    token = res.ok ? tokenDaResposta(await lerJson(res)) : null;
  } catch (e) {
    falha = e?.message || String(e);
  }

  if (token) {
    salvarToken(token);
    info('Token do computador recebido: o token antigo saiu deste computador', { metadata: { ...AREA, idempresa } });
    return 'ok';
  }
  if (res && (res.status === 409 || res.status === 401)) {
    warn('O sistema não registrou este computador sozinho: tela Conectar', { metadata: { ...AREA, http: res.status } });
    if (!registroRecusado) {
      registroRecusado = true;
      avisar();
    }
    return 'conectar';
  }
  warn('Troca pelo token do computador falhou: segue com o token antigo e tenta de novo em 10 min', {
    metadata: { ...AREA, http: res ? res.status : null, error: falha },
  });
  timerRegistro = setTimeout(() => {
    registrar().catch((e) => warn('Falha na troca pelo token do computador', { metadata: { ...AREA, error: e?.message || String(e) } }));
  }, TENTAR_DE_NOVO_MS);
  timerRegistro.unref?.();
  return 'depois';
}

function mensagemDoErro(res) {
  if (res.status === 429) {
    const minutos = Math.max(1, Math.ceil((Number(res.headers?.get?.('retry-after')) || 0) / 60));
    return `Muitas tentativas seguidas. Espere ${minutos} minuto${minutos > 1 ? 's' : ''} e tente de novo.`;
  }
  if (res.status >= 500) return `O sistema não respondeu agora (erro ${res.status}). Tente de novo em alguns minutos.`;
  if (res.status === 404 || res.status === 405) return 'O sistema ainda não aceita esta conexão. Fale com o suporte.';
  if (res.ok) return 'Resposta inesperada do sistema. Tente de novo ou fale com o suporte.';
  return 'Usuário ou senha não conferem. Use o mesmo usuário e a mesma senha do sistema.';
}

/**
 * Tela Conectar: usuário e senha do sistema → token do computador + empresa. A senha só passa por aqui
 * (nunca é guardada nem logada).
 * @returns {Promise<{ ok: true, idempresa: number }|{ ok: false, mensagem: string }>}
 */
async function entrar({ nome, senha } = {}) {
  const usuario = String(nome ?? '').trim();
  const segredo = String(senha ?? '');
  if (!usuario || !segredo) return { ok: false, mensagem: 'Informe o usuário e a senha.' };
  const apiUrl = comBarra(String(store.get('apiUrl') || '').trim() || API_PADRAO);

  let res;
  let corpo;
  try {
    res = await fetch(`${apiUrl}impressao/dispositivo/entrar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-JV-Maquina': maquina(), 'X-JV-Versao': VERSAO },
      body: JSON.stringify({ nome: usuario, senha: segredo, maquina: maquina() }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    corpo = await lerJson(res);
  } catch (e) {
    warn('Conectar: sem resposta do sistema', { metadata: { ...AREA, error: e?.message || String(e) } });
    return { ok: false, mensagem: 'Sem conexão com o sistema. Confira a internet deste computador e tente de novo.' };
  }

  const token = res.ok ? tokenDaResposta(corpo) : null;
  const idempresa = Number(corpo?.result?.idempresa ?? corpo?.idempresa ?? store.get('idempresa'));
  if (token && idempresa) {
    salvarToken(token);
    store.set({ idempresa: String(idempresa), apiUrl });
    info('Computador conectado com usuário e senha', { metadata: { ...AREA, idempresa } });
    return { ok: true, idempresa };
  }
  warn('Conectar: o sistema não aceitou', { metadata: { ...AREA, http: res.status } });
  return { ok: false, mensagem: mensagemDoErro(res) };
}

/** Para a tela: que credencial está valendo e, se a tela Conectar é necessária, por quê. */
function estado() {
  const cred = credencial();
  let motivo = null;
  if (store.get(CHAVE_RECUSA)) motivo = 'token_recusado';
  else if (registroRecusado) motivo = 'registro_recusado';
  else if (!cred) motivo = 'sem_credencial';
  return { tipo: cred ? cred.tipo : null, idempresa: cred ? cred.idempresa : null, precisaConectar: motivo !== null, motivo };
}

/** Na abertura: registra quem chama a tela Conectar e, se ainda não tem token do computador, troca o antigo. */
function iniciar(opcoes = {}) {
  if (typeof opcoes.aoPrecisarConectar === 'function') aoPrecisarConectar = opcoes.aoPrecisarConectar;
  if (tokenGuardado() && store.get('apiToken')) store.delete('apiToken'); // troca interrompida no meio
  return registrar();
}

/** Tira token de um texto que vai sair do computador (logs sob comando). */
const mascarar = (texto) => String(texto)
  .replace(/jvp_[0-9A-Za-z]+/g, 'jvp_***')
  .replace(/(bearer\s+)[^\s"',;]+/gi, '$1***');

module.exports = {
  VERSAO,
  maquina,
  credencial,
  observar,
  consultaLiberada,
  trocarSeVeioNovo,
  registrar,
  entrar,
  estado,
  iniciar,
  mascarar,
};
