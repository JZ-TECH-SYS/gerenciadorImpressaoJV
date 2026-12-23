// core/impressora/guardaPapel.js
// v5.1 — o que fazer com a resposta do sensor (sensorPapel.js):
//   sem papel antes do cupom  → não imprime, guarda e segura a fila (os pedidos esperam no sistema);
//   acabou no meio            → não conta como impresso; guarda para sair de novo;
//   voltou o papel            → sai tudo sozinho, na ordem; o cortado sai inteiro com "2ª VIA" no topo;
//   ela calou (desligada, cabo, tampa) → segura também: quem solta é ela ou a loja. O cupom em que ela calou não se
//                               repete: fica com erro, para a loja conferir.
// Nada disto acontece na loja que não passou no teste sem papel da tela Papel: lá é tudo como na 5.0 (João, 23/12/2026).
// Reimprimir sozinho só vale para papel acabado (João, 22/12/2026: cupom repetido e marcado custa menos que pedido
// perdido); no resto segue a regra de 25/11: quem decide reimprimir é a loja.
// ponytail: segura a fila inteira, não por impressora — toda loja usa uma só (conferido em 22/12/2026).
const Store = require('electron-store');
const sensor = require('./sensorPapel');
const imprimirHTML = require('./imprimirHtml');
const confirmacao = require('./confirmacao');
const { info, warn } = require('../utils/printerLogger');

const store = new Store();
const CHAVE = 'cupons_sem_papel'; // [{ id, idprint, documento, impressora, html, vias, conferir, tentativas, detalhe, em }]; vias = quantas já foram para o papel
const VALIDADE_MS = 12 * 60 * 60 * 1000;
const RECENTE_MS = 2 * 60 * 1000; // viu papel há menos que isto: imprime sem perguntar de novo
const MAX_TENTATIVAS = 3;
const MUDA_MS = 30 * 1000; // sem resposta há mais que isto: segura, e a tela pede para conferir se está ligada
const MAX_CORTES = 3; // bobina nenhuma acaba 3 vezes seguidas em 10 min, sem um cupom inteiro no meio: quem está errado é o sensor
const CORTES_MS = 10 * 60 * 1000;
const POUCO_MS = 30 * 60 * 1000;
const VOLTA_MS = 3000;
const DEMORA_MS = 10 * 60 * 1000;
const SIMULACAO_MS = 3 * 60 * 1000;
const CALOU = 'a impressora parou de responder neste cupom: confira se ele saiu';

const acabou = (papel) => papel === 'sem' || papel === 'tampa' || papel === 'muda';
const ultima = new Map(); // impressora → { papel, em }
const calou = (impressora) => ultima.get(impressora)?.papel === 'muda';
let falta = null; // { impressora, papel, desde, vista }
let simulado = null; // { papel, ate }
let ignorarAte = 0;
let cortes = []; // horas dos "acabou no meio" seguidos
let avisouPouco = 0;
let avisos = { aoFaltar() {}, aoVoltar() {}, aoAcabar() {} };
let timer = null;
let andando = false;

const lista = () => {
  const l = store.get(CHAVE);
  return Array.isArray(l) ? l.filter((c) => Date.now() - c.em < VALIDADE_MS) : [];
};
const pausada = () => store.get('impressao_pausadaPeloUsuario') === true;
const simulando = () => Boolean(simulado && simulado.ate > Date.now());
const vale = (impressora) => simulando() || (Date.now() >= ignorarAte && sensor.confiavel(impressora));

/** A tela que falha não pode parar a fila. */
function avisar(qual) {
  try { avisos[qual](estado()); } catch (e) { warn('Papel: falha ao avisar', { metadata: { qual, error: e?.message || String(e) } }); }
}

function lembrar(impressora, papel) {
  if (!papel) return null;
  const antes = ultima.get(impressora)?.papel;
  ultima.set(impressora, { papel, em: Date.now() });
  // só na virada, e o sensor que pisca com a bobina balançando não avisa a noite inteira
  if (papel === 'pouco' && antes !== 'pouco' && Date.now() - avisouPouco > POUCO_MS && sensor.confiavel(impressora)) { avisouPouco = Date.now(); avisar('aoAcabar'); }
  return papel;
}
const ler = async (impressora, opcoes) => lembrar(impressora, simulando() ? simulado.papel : await sensor.ler(impressora, opcoes));

/**
 * Quem já provou que responde e agora calou está desligada, sem cabo ou de tampa aberta: insiste 30 s e aí é 'muda'.
 * null = não dá para concluir (nunca provou, ou quem não responde é o Windows): segue como na 5.0.
 */
async function insistir(impressora) {
  if (simulando() || sensor.situacao(impressora) !== 'provado') return null;
  for (const ate = Date.now() + MUDA_MS; ;) {
    const { papel, canal } = await sensor.descobrir(impressora); // relê a porta: podem ter trocado no Windows
    if (papel) return lembrar(impressora, papel);
    if (!canal || !vale(impressora)) return null;
    if (Date.now() >= ate) return lembrar(impressora, 'muda');
    await new Promise((r) => { setTimeout(r, VOLTA_MS); });
  }
}

/** Antes do cupom. true também para quem não tem sensor (segue como sempre foi). */
async function temPapel(impressora) {
  if (!vale(impressora)) return true;
  const u = ultima.get(impressora);
  if (!simulando() && u && !acabou(u.papel) && Date.now() - u.em < RECENTE_MS) return true;
  return !acabou(await ler(impressora, { confirma: true }) || await insistir(impressora));
}

// Computador ligado antes da impressora: ninguém respondeu na abertura. Depois do 1º cupom ela está ligada: pergunta
// mais uma vez, e só. A que não sabe responder não pode atrasar cupom o dia inteiro.
const reperguntei = new Set();
function reaprender(impressora) {
  const s = sensor.saber(impressora);
  if (s?.viuPapel || s?.desligado || reperguntei.has(impressora)) return;
  reperguntei.add(impressora);
  sensor.descobrir(impressora).catch(() => {});
}

/** Tira o sensor do caminho por 12 h: a loja disse que tem papel, ou ele acusou falta vezes demais. */
function ignorar(motivo) {
  ignorarAte = Date.now() + VALIDADE_MS;
  warn('Papel: sensor ignorado por 12 h', { metadata: { impressora: falta?.impressora || null, motivo } });
}

/** Depois do cupom: true = a impressora confirma que ainda tem papel; false = acabou no meio (ou ela calou); null = não dá para saber. */
async function saiuInteiro(impressora) {
  if (simulando()) return null; // ensaio: o pedido de verdade que estava saindo não vira 2ª via
  if (!vale(impressora)) { reaprender(impressora); return null; }
  // ~3 s: ela ainda imprime o que está na memória
  const logo = await ler(impressora, { vezes: 4, confirma: true });
  const papel = logo || await insistir(impressora);
  if (!acabou(papel)) {
    if (!logo) return null; // calou e voltou: pode ter sido bobina trocada às pressas
    cortes = [];
    return true;
  }
  cortes = [...cortes.filter((em) => Date.now() - em < CORTES_MS), Date.now()];
  if (cortes.length >= MAX_CORTES) ignorar(`acusou "${papel}" em ${cortes.length} cupons seguidos`);
  return false;
}

/** A prova mais forte, para a API: ela disse que tem papel e o cupom não ficou parado na fila do Windows. */
function provar(impressora, via, inteiro) {
  if (inteiro && !via.demorou && via.resultado === 'impresso' && sensor.situacao(impressora) === 'provado') via.confirmacao = 'sensor_papel';
}

/** `vista` = já ouvimos dela que falta papel (na abertura do app ainda não: pode ter voltado, ou estar desligada). */
function faltar(impressora, vista = true) {
  if (falta) return;
  const papel = ultima.get(impressora)?.papel;
  falta = { impressora, papel: acabou(papel) ? papel : 'sem', desde: Date.now(), vista: vista && papel !== 'muda' ? Date.now() : 0, avisado: vista };
  agendar();
  warn('Papel: segurando os cupons até a impressora voltar', { metadata: { impressora, papel: falta.papel, simulado: simulando() } });
  if (vista) avisar('aoFaltar');
}

/**
 * Cupom que não saiu (`vias: 1` = saiu um pedaço). Sai sozinho quando ela voltar. Devolve o motivo, para a API.
 * `conferir`: ela calou neste cupom, sem dizer que faltou papel. Este não sai de novo: termina com erro, para a loja.
 */
function guardar(cupom) {
  const conferir = cupom.vias > 0 && calou(cupom.impressora);
  store.set(CHAVE, [...lista(), { ...cupom, conferir, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, em: Date.now() }].slice(-50));
  faltar(cupom.impressora);
  if (conferir) return CALOU;
  if (cupom.vias) return 'acabou o papel no meio do cupom: sai de novo com 2ª VIA';
  return estado().muda ? 'impressora não responde: sai sozinho quando ela voltar' : 'impressora sem papel: sai sozinho quando trocar a bobina';
}

// white-space: o cupom é "pre", e linha mais larga que o papel faz o Chromium encolher a página inteira
const FAIXA = '<div style="white-space:normal;font-family:Arial,sans-serif;line-height:1.2;text-align:center;font-weight:bold;border:3px solid #000;padding:4px;margin:0 0 8px">'
  + '<div style="font-size:26px">2ª VIA</div><div style="font-size:13px">A 1ª PODE TER SAÍDO CORTADA.<br>CONFIRA SE JÁ NÃO ESTÁ SENDO FEITO</div></div>';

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

/** Fim da história de um cupom. Comanda de mais de uma via só responde à API na última, com o resultado de todas. */
function encerrar(c, via) {
  tirar(c);
  info('Papel: cupom guardado terminou', { metadata: { idprint: c.idprint, ...via } });
  if (!c.idprint) return;
  const detalhe = [...(c.detalhe || []), via];
  const irma = lista().find((x) => x.idprint === c.idprint);
  if (irma) mudar(irma, { detalhe }); else confirmacao.avisarGuardado(c.idprint, detalhe);
}

/** Imprime um cupom guardado. false = a próxima volta pergunta de novo antes de seguir (acabou, falhou ou ela calou). */
async function soltar(c) {
  if (c.conferir) { encerrar(c, { resultado: 'erro', etapa: 'papel', erro: CALOU, impressora: c.impressora, documento: c.documento }); return true; }
  const vias = c.vias + 1;
  // nome próprio na fila do Windows: a via anterior pode estar presa lá com o nome dela
  const documento = c.documento && c.vias ? `${c.documento}-${vias}via` : c.documento;
  const html = documento === c.documento ? c.html : c.html.replace(`<title>${c.documento}</title>`, `<title>${documento}</title>`);
  mudar(c, { vias }); // antes de imprimir: se o app fechar agora, da próxima vez ele sai marcado
  let via = { resultado: 'impresso', confirmacao: 'indisponivel' };
  let falhou = false;
  const soltarVez = await sensor.pegar();
  try {
    await imprimirHTML({ msg: c.vias ? comSegundaVia(html) : html, printerName: c.impressora, paperWidthMm: Number(store.get('printer_paper_mm')) || null });
    if (documento) via = await confirmacao.rastrearJob({ impressora: c.impressora, documento });
  } catch (e) {
    falhou = true;
    const erro = e?.message || String(e);
    // travou depois de mandar imprimir: pode ter saído. Como no laço, quem decide é a fila do Windows, e não repete
    if (e?.travou && documento) via = await confirmacao.rastrearJob({ impressora: c.impressora, documento, travou: erro, limiteMs: 0 });
    else via = { resultado: 'erro', etapa: e?.travou ? 'travou' : 'antes_spooler', erro };
  } finally { soltarVez(); }

  let seguir = false; // depois de uma falha, pergunta de novo antes do próximo
  if (via.etapa === 'antes_spooler') { // nem chegou ao Windows
    const tentativas = (c.tentativas || 0) + 1;
    warn('Papel: o cupom guardado não saiu', { metadata: { idprint: c.idprint, tentativas, error: via.erro } });
    if (tentativas < MAX_TENTATIVAS) { mudar(c, { vias: c.vias, tentativas }); return false; }
  } else if (!falhou) {
    const inteiro = await saiuInteiro(c.impressora);
    const emUso = vale(c.impressora);
    if (inteiro === false) {
      if (emUso) { if (calou(c.impressora)) mudar(c, { conferir: true }); return false; }
      via = { resultado: 'erro', etapa: 'papel', erro: 'a impressora acusa falta de papel (ou cala) toda vez: confira se este cupom saiu' };
    } else provar(c.impressora, via, inteiro);
    seguir = inteiro !== null || !emUso;
  }
  encerrar(c, { ...via, impressora: c.impressora, documento });
  return seguir;
}

/** Uma volta enquanto segura: tem papel? Então solta os guardados, na ordem. */
async function volta() {
  const { impressora } = falta;
  if (vale(impressora)) {
    const papel = await ler(impressora);
    if (falta.impressora !== impressora) return; // a loja trocou de impressora no meio da pergunta
    if (papel) falta.vista = Date.now();
    if (acabou(papel)) falta.papel = papel;
    if (!papel || acabou(papel)) {
      if (!falta.avisado) { falta.avisado = true; avisar('aoFaltar'); }
      return;
    }
  }
  // relê a cada cupom: outro pode ter entrado na lista enquanto este saía
  for (let [c] = lista(); c; [c] = lista()) if (pausada() || !(await soltar(c))) return;
  info('Papel: fila liberada', { metadata: { impressora, segundos: Math.round((Date.now() - falta.desde) / 1000) } });
  falta = null;
  avisar('aoVoltar');
}

async function passo() {
  if (andando || !falta) return;
  if (pausada()) { Object.assign(falta, { vista: Date.now(), avisado: false }); return; } // retomou e ainda falta: avisa de novo
  andando = true;
  try { await volta(); } finally { andando = false; }
}

function agendar(ms) {
  clearTimeout(timer);
  // bobina que só vão trocar no dia seguinte: não ocupa o computador a noite inteira perguntando
  const espera = ms ?? (Date.now() - falta.desde < DEMORA_MS ? VOLTA_MS : 5 * VOLTA_MS);
  timer = setTimeout(async () => {
    try { await passo(); } catch (e) { warn('Papel: falha na volta', { metadata: { error: e?.message || String(e) } }); }
    if (falta) agendar();
  }, espera);
}

/** "Tem papel, imprimir assim mesmo": o sensor desta impressora fica de fora por 12 h. */
function imprimirAssimMesmo() {
  simulado = null;
  ignorar('a loja mandou imprimir assim mesmo');
  agendar(0);
}

/** Os testes da tela voltam a perguntar (desfazem o "imprimir assim mesmo"). */
const voltarAPerguntar = () => { ignorarAte = 0; cortes = []; };

/** A loja trocou a impressora padrão: o que esperava pela antiga sai na nova. */
function trocarImpressora(antiga, nova) {
  if (!nova || nova === antiga) return;
  voltarAPerguntar(); // o que se sabia era da antiga
  store.set(CHAVE, lista().map((c) => (c.impressora === antiga ? { ...c, impressora: nova } : c)));
  if (falta?.impressora === antiga) { Object.assign(falta, { impressora: nova, vista: Date.now() }); agendar(0); }
}

/** Ensaio da tela Papel: 'sem' finge que acabou; null desfaz. Acaba sozinho em 3 min. */
function simular(papel) {
  simulado = papel ? { papel, ate: Date.now() + SIMULACAO_MS } : null;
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
    muda: Boolean(falta && vale(falta.impressora) && Date.now() - falta.vista > MUDA_MS), // nem respondeu: desligada? cabo?
    desde: falta?.desde || null,
    esperando: lista().filter((c) => !c.conferir).length,
    conferir: lista().some((c) => c.conferir), // um cupom em que ela calou: só a loja sabe se saiu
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
  iniciar, parar, temPapel, saiuInteiro, provar, guardar, passo, estado, simular, imprimirAssimMesmo, voltarAPerguntar, trocarImpressora, comSegundaVia, ler,
  segurando: () => Boolean(falta),
};
