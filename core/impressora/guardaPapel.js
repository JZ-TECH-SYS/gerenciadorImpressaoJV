// core/impressora/guardaPapel.js
// v5.1 — o que fazer com a resposta do sensor (sensorPapel.js):
//   sem papel antes do cupom  → não imprime, guarda e segura a fila (os pedidos esperam no sistema);
//   acabou no meio            → não conta como impresso; guarda para sair de novo;
//   voltou o papel            → sai tudo sozinho, na ordem; o cortado sai inteiro com "2ª VIA" no topo.
// Reimprimir sozinho só vale aqui (João, 22/12/2026: cupom repetido e marcado custa menos que pedido perdido); no resto
// segue a regra de 25/11: quem decide reimprimir é a loja.
// ponytail: segura a fila inteira, não por impressora — toda loja usa uma só (conferido em 22/12/2026).
const Store = require('electron-store');
const sensor = require('./sensorPapel');
const imprimirHTML = require('./imprimirHtml');
const confirmacao = require('./confirmacao');
const { info, warn } = require('../utils/printerLogger');

const store = new Store();
const CHAVE = 'cupons_sem_papel'; // [{ id, idprint, documento, impressora, html, largura, cortado, em }]
const VALIDADE_MS = 12 * 60 * 60 * 1000;
const RECENTE_MS = 2 * 60 * 1000; // viu papel há menos que isto: imprime sem perguntar de novo
const MAX_TENTATIVAS = 3;
const MUDA_MS = 3 * 60 * 1000; // segurando e a impressora parou de responder: solta, como era sem sensor
const VOLTA_MS = 3000;
const DEMORA_MS = 10 * 60 * 1000;
const SIMULACAO_MS = 3 * 60 * 1000;

const acabou = (papel) => papel === 'sem' || papel === 'tampa';
const ultima = new Map(); // impressora → { papel, em }
let falta = null; // { impressora, papel, desde, vista }
let simulado = null; // { papel, ate }
let ignorarAte = 0;
let avisos = { aoFaltar() {}, aoVoltar() {}, aoAcabar() {} };
let timer = null;

const lista = () => {
  const l = store.get(CHAVE);
  return Array.isArray(l) ? l.filter((c) => Date.now() - c.em < VALIDADE_MS) : [];
};
const simulando = () => Boolean(simulado && simulado.ate > Date.now());
const vale = (impressora) => simulando() || (Date.now() >= ignorarAte && sensor.confiavel(impressora));

async function ler(impressora, opcoes) {
  const papel = simulando() ? simulado.papel : await sensor.ler(impressora, opcoes);
  if (!papel) return null;
  const antes = ultima.get(impressora)?.papel;
  ultima.set(impressora, { papel, em: Date.now() });
  if (papel === 'pouco' && antes !== 'pouco' && sensor.confiavel(impressora)) avisos.aoAcabar(estado()); // só na virada
  return papel;
}

/** Antes do cupom. true também para quem não tem sensor (segue como sempre foi). */
async function temPapel(impressora) {
  if (!vale(impressora)) return true;
  const u = ultima.get(impressora);
  if (!simulando() && u && !acabou(u.papel) && Date.now() - u.em < RECENTE_MS) return true;
  return !acabou(await ler(impressora));
}

// Computador ligado antes da impressora: ninguém respondeu na abertura. Depois de um cupom ela está ligada: pergunta.
const RETENTA_MS = 10 * 60 * 1000;
function reaprender(impressora) {
  const s = sensor.saber(impressora);
  if (s?.viuPapel || s?.desligado || (s && Date.now() - Date.parse(s.em) < RETENTA_MS)) return;
  sensor.descobrir(impressora).catch(() => {});
}

/** Depois do cupom: true = a impressora confirma que ainda tem papel; false = acabou no meio; null = não respondeu. */
async function saiuInteiro(impressora) {
  // a loja mandou imprimir assim mesmo, mas o sensor voltou a dizer que tem papel: não estava travado
  if (Date.now() < ignorarAte && !acabou(await sensor.ler(impressora) || 'sem')) ignorarAte = 0;
  if (!vale(impressora)) { reaprender(impressora); return null; }
  const papel = await ler(impressora, { vezes: 4 }); // ~3 s: ela ainda imprime o que está na memória
  return papel ? !acabou(papel) : null;
}

function faltar(impressora, avisar = true) {
  if (falta) return;
  falta = { impressora, papel: ultima.get(impressora)?.papel || 'sem', desde: Date.now(), vista: Date.now(), avisado: avisar };
  warn('Papel: acabou. Segurando os cupons até trocar a bobina', { metadata: { impressora, papel: falta.papel, simulado: simulando() } });
  if (avisar) avisos.aoFaltar(estado());
  agendar();
}

/** Cupom que não saiu (cortado = saiu um pedaço). Sai sozinho quando o papel voltar. */
function guardar(cupom) {
  store.set(CHAVE, [...lista(), { ...cupom, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, em: Date.now() }].slice(-50));
  faltar(cupom.impressora);
}

// white-space: o cupom é "pre", e linha mais larga que o papel faz o Chromium encolher a página inteira
const FAIXA = '<div style="white-space:normal;font-family:Arial,sans-serif;line-height:1.2;text-align:center;font-weight:bold;border:3px solid #000;padding:4px;margin:0 0 8px">'
  + '<div style="font-size:26px">2ª VIA</div><div style="font-size:13px">A 1ª SAIU CORTADA: ACABOU O PAPEL.<br>CONFIRA SE JÁ NÃO ESTÁ SENDO FEITO</div></div>';

/** A faixa entra no começo do corpo (o mesmo lugar da faixa de reenvio do sistema); o resto do cupom fica idêntico. */
function comSegundaVia(html) {
  const corpo = /<body[^>]*>/i.exec(html);
  const estilo = html.toLowerCase().lastIndexOf('</style>');
  let pos;
  if (corpo) pos = corpo.index + corpo[0].length;
  else if (estilo >= 0) pos = estilo + '</style>'.length;
  else [{ length: pos }] = /^\s*(?:<!doctype[^>]*>)?\s*(?:<title>[^<]*<\/title>)?/i.exec(html);
  return html.slice(0, pos) + FAIXA + html.slice(pos).trimStart(); // espaço solto depois do <style> viraria linha em branco
}

const tirar = (c) => store.set(CHAVE, lista().filter((x) => x.id !== c.id));
const mudar = (c, dados) => store.set(CHAVE, lista().map((x) => (x.id === c.id ? { ...x, ...dados } : x)));

/** Imprime um cupom guardado. false = acabou o papel de novo. */
async function soltar(c) {
  // nome próprio na fila do Windows: a 1ª via pode estar presa lá com o nome antigo
  const documento = c.documento && c.cortado ? `${c.documento}-2via` : c.documento;
  const html = documento === c.documento ? c.html : c.html.replace(`<title>${c.documento}</title>`, `<title>${documento}</title>`);
  let via = { resultado: 'impresso' };
  const soltarVez = await sensor.pegar();
  try {
    await imprimirHTML({ msg: c.cortado ? comSegundaVia(html) : html, printerName: c.impressora, paperWidthMm: c.largura || null });
    if (documento) via = await confirmacao.rastrearJob({ impressora: c.impressora, documento });
  } finally { soltarVez(); }
  const inteiro = await saiuInteiro(c.impressora);
  if (inteiro === false) return false;
  tirar(c);
  if (via.resultado === 'erro') { // está com o Windows: vale a vigia de sempre
    if (c.idprint) confirmacao.vigiarTardio(c.idprint, [{ ...via, documento, impressora: c.impressora }]);
    return true;
  }
  info('Papel: cupom guardado impresso', { metadata: { idprint: c.idprint, segundaVia: c.cortado, impressora: c.impressora } });
  if (c.idprint && !lista().some((x) => x.idprint === c.idprint)) {
    confirmacao.avisarSaiu(c.idprint, c.impressora, inteiro && sensor.situacao(c.impressora) === 'provado' ? 'sensor_papel' : 'fila_windows');
  }
  return true;
}

/** Uma volta enquanto segura: tem papel? Então solta os guardados, na ordem. */
async function passo() {
  if (!falta || store.get('impressao_pausadaPeloUsuario') === true) return;
  const { impressora } = falta;
  if (vale(impressora)) {
    const papel = await ler(impressora);
    if (papel) falta.vista = Date.now();
    if (papel ? acabou(papel) : Date.now() - falta.vista < MUDA_MS) {
      if (papel) falta.papel = papel;
      if (!falta.avisado) { falta.avisado = true; avisos.aoFaltar(estado()); }
      return;
    }
  }
  for (const c of lista()) {
    let saiu = false;
    try { saiu = await soltar(c); } catch (e) {
      // travou depois de mandar imprimir = pode ter saído: não repete, o erro fica na tela e a loja decide
      const tentativas = (c.tentativas || 0) + 1;
      const desiste = Boolean(e?.travou) || tentativas >= MAX_TENTATIVAS;
      warn('Papel: o cupom guardado não saiu', { metadata: { idprint: c.idprint, tentativas, desiste, error: e?.message || String(e) } });
      if (desiste) { tirar(c); continue; }
      mudar(c, { tentativas });
      return;
    }
    if (!saiu) { mudar(c, { cortado: true }); return; }
  }
  info('Papel: voltou. Fila liberada', { metadata: { impressora, segundos: Math.round((Date.now() - falta.desde) / 1000) } });
  falta = null;
  avisos.aoVoltar(estado());
}

function agendar() {
  clearTimeout(timer);
  // bobina que só vão trocar no dia seguinte: não ocupa o computador a noite inteira perguntando
  const espera = Date.now() - falta.desde < DEMORA_MS ? VOLTA_MS : 5 * VOLTA_MS;
  timer = setTimeout(async () => {
    try { await passo(); } catch (e) { warn('Papel: falha na volta', { metadata: { error: e?.message || String(e) } }); }
    if (falta) agendar();
  }, espera);
}

/** "Tem papel, imprimir assim mesmo": o sensor desta impressora fica de fora por 12 h. */
function imprimirAssimMesmo() {
  ignorarAte = Date.now() + VALIDADE_MS;
  simulado = null;
  warn('Papel: a loja mandou imprimir assim mesmo; sensor ignorado por 12 h', { metadata: { impressora: falta?.impressora || null } });
}

/** O teste com papel da tela volta a perguntar (desfaz o "imprimir assim mesmo"). */
const voltarAPerguntar = () => { ignorarAte = 0; };

/** Ensaio da tela Papel: 'sem' finge que acabou; null desfaz. Acaba sozinho em 3 min. */
function simular(papel) {
  simulado = papel ? { papel, ate: Date.now() + SIMULACAO_MS } : null;
  if (!papel && falta) falta.vista = 0; // impressora sem sensor: não espera por uma resposta que não vem
}

function estado() {
  const impressora = String(falta?.impressora || store.get('printer') || '');
  const s = sensor.saber(impressora);
  const u = ultima.get(impressora);
  return {
    impressora,
    canal: s?.canal || null,
    lingua: s?.lingua ? sensor.LINGUAS[s.lingua].nome : null,
    sensor: sensor.situacao(impressora),
    confiavel: sensor.confiavel(impressora),
    papel: falta?.papel || (Date.now() - (u?.em || 0) < RECENTE_MS ? u.papel : null),
    segurando: Boolean(falta),
    desde: falta?.desde || null,
    esperando: lista().length,
    simulando: simulando(),
    ignorado: Date.now() < ignorarAte,
  };
}

/** Na abertura: descobre a impressora e retoma o que ficou guardado (o app pode ter fechado sem papel). */
function iniciar(chamadas = {}) {
  avisos = { ...avisos, ...chamadas };
  const impressora = String(store.get('printer') || '');
  if (impressora) sensor.descobrir(impressora).catch(() => {});
  if (lista().length) faltar(lista()[0].impressora, false); // só avisa se ainda estiver sem papel
}

function parar() { clearTimeout(timer); timer = null; }

module.exports = {
  iniciar, parar, temPapel, saiuInteiro, guardar, passo, estado, simular, imprimirAssimMesmo, voltarAPerguntar, comSegundaVia, ler,
  segurando: () => Boolean(falta),
};
