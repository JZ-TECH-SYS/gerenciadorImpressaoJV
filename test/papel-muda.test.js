// v5.1 — a impressora que já provou que responde e calou (desligada, cabo, tampa aberta). Node puro: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('./apoio/impressora-de-mentira');
const sensor = require('../core/impressora/sensorPapel');
const guarda = require('../core/impressora/guardaPapel');
const teste = require('../core/impressora/testePapel');
const { rastrearJob, decidirTardios } = require('../core/impressora/confirmacao');
const { startWatcher, stopWatcher } = require('../core/api/ticketWatcher');

const { IMP, dados, impressos, hooks, papel, canal, zerar, conhecida, dorme, espera } = m;
test.before(m.abrir);
test.beforeEach(() => { zerar(); guarda.voltarAPerguntar(); });
test.after(() => { stopWatcher(); guarda.parar(); m.servidor.close(); setTimeout(() => process.exit(), 200).unref(); });

const saiu = () => impressos.map((o) => `${/Pedido \d+/.exec(o.msg)[0]}${o.msg.includes('2ª VIA') ? ' 2ª VIA' : ''}`);
const cupom = (mais) => ({ idprint: null, documento: null, impressora: IMP, html: '<div>Pedido 9</div>', vias: 0, ...mais });
const CONFIRA = 'a impressora parou de responder neste cupom: confira se ele saiu';
const paraApi = () => decidirTardios(dados.impressao_tardios, new Map(), Date.now()).envios.map((e) => [e.idprint, e.status, e.erro]);

let salto = 0; // cada teste começa 10 min depois do outro: o papel visto no anterior já não é recente
/** O Windows de mentira: diz a porta (ou não responde) e cada pergunta "gasta" 15 s do relógio. */
function windows(t, porta = canal, aoPerguntar = () => {}) {
  const { now } = Date; const perguntas = { n: 0 }; salto += 600000;
  const resposta = () => (papel.muda ? null : papel.estado);
  t.mock.method(Date, 'now', () => now() + salto);
  t.mock.method(sensor, 'ler', async () => resposta());
  t.mock.method(sensor, 'descobrir', async () => { perguntas.n += 1; salto += 15000; aoPerguntar(perguntas.n); return { papel: porta && resposta(), canal: porta }; });
  return perguntas;
}

test('desligada antes do cupom: insiste, segura sem mandar nada, e quando volta ele sai sem faixa', async (t) => {
  windows(t); papel.muda = true;
  assert.equal(await guarda.temPapel(IMP), false);
  assert.equal(guarda.guardar(cupom()), 'impressora não responde: sai sozinho quando ela voltar');
  assert.deepEqual([guarda.estado().muda, impressos.length], [true, 0]);
  papel.muda = false; await guarda.passo();
  assert.deepEqual([saiu(), guarda.segurando()], [['Pedido 9'], false]);
});

test('calou logo depois do cupom e não voltou: não conta como impresso nem se repete, a loja confere; a outra via da comanda sai', async (t) => {
  windows(t); papel.muda = true;
  assert.equal(await guarda.saiuInteiro(IMP), false);
  assert.equal(guarda.guardar(cupom({ idprint: 9, vias: 1 })), CONFIRA);
  guarda.guardar(cupom({ idprint: 9, html: '<div>Pedido 9 via B</div>' }));
  assert.deepEqual([guarda.estado().muda, guarda.estado().esperando, guarda.estado().conferir], [true, 1, true], 'a tela não promete que ele sai sozinho');
  await guarda.passo(); assert.deepEqual([impressos.length, guarda.segurando()], [0, true]);
  papel.muda = false; await guarda.passo();
  assert.deepEqual([impressos.map((o) => o.msg), guarda.segurando(), guarda.estado().conferir], [['<div>Pedido 9 via B</div>'], false, false]);
  assert.deepEqual(paraApi(), [[9, 'erro', CONFIRA]], 'e não "impresso" por causa da outra via');
});

test('calou logo depois de um guardado: ele também não se repete, e o próximo só sai quando ela volta', async (t) => {
  windows(t); guarda.guardar(cupom({ idprint: 9 })); guarda.guardar(cupom({ html: '<div>Pedido 10</div>' }));
  hooks.durante = async () => { papel.muda = impressos.length === 1; };
  await guarda.passo(); assert.deepEqual([saiu(), guarda.segurando(), guarda.estado().conferir], [['Pedido 9'], true, true]);
  papel.muda = false; await guarda.passo();
  assert.deepEqual([saiu(), guarda.segurando(), paraApi()], [['Pedido 9', 'Pedido 10'], false, [[9, 'erro', CONFIRA]]]);
});

test('teste 3 com impressora que cala de tampa aberta: não promete 2ª VIA; a simulação depois dele promete e cumpre', async (t) => {
  windows(t); hooks.durante = async () => { papel.muda = impressos.length === 1; };
  const r = await teste.testar('acabar_no_meio');
  assert.deepEqual([r.ok, /não se repete/.test(r.texto), guarda.segurando()], [true, true, true]);
  papel.muda = false; await guarda.passo(); assert.deepEqual([impressos.length, guarda.segurando()], [1, false]);
  papel.muda = true; await guarda.saiuInteiro(IMP); // calou por último
  await teste.testar('simular'); papel.muda = false; await teste.testar('papel_trocado'); await guarda.passo();
  assert.deepEqual([impressos.length, impressos[2].msg.includes('2ª VIA'), guarda.segurando()], [3, true, false]);
});

test('calou só um instante (acordando, porta ocupada): segue a vida, sem dizer que ela confirmou', async (t) => {
  const perguntas = windows(t, canal, (n) => { papel.muda = n < 2; }); papel.muda = true;
  assert.deepEqual([await guarda.saiuInteiro(IMP), perguntas.n, guarda.estado().papel], [null, 2, 'ok']);
});

test('sensor que mente é o que acusa falta em 3 cupons seguidos; com cupom inteiro no meio, é bobina mesmo', async (t) => {
  windows(t);
  for (let i = 0; i < 4; i += 1) {
    papel.estado = 'sem'; assert.equal(await guarda.saiuInteiro(IMP), false);
    papel.estado = 'ok'; assert.equal(await guarda.saiuInteiro(IMP), true);
  }
  assert.equal(guarda.estado().ignorado, false);
  papel.estado = 'sem'; for (let i = 0; i < 3; i += 1) assert.equal(await guarda.saiuInteiro(IMP), false);
  assert.equal(guarda.estado().ignorado, true);
});

test('não dá para concluir que ela calou: Windows sem resposta, nunca provou, ou a loja mandou imprimir', async (t) => {
  const perguntas = windows(t, null); papel.muda = true;
  assert.deepEqual([await guarda.temPapel(IMP), await guarda.saiuInteiro(IMP), perguntas.n], [true, null, 2], 'Windows sem resposta: pergunta uma vez e segue');
  conhecida({ viuFalta: false });
  assert.deepEqual([await guarda.temPapel(IMP), await guarda.saiuInteiro(IMP), perguntas.n], [true, null, 2], 'nunca acusou falta: nem insiste');
  conhecida(); guarda.imprimirAssimMesmo();
  assert.deepEqual([await guarda.temPapel(IMP), await guarda.saiuInteiro(IMP), perguntas.n], [true, null, 2]);
});

test('cupom que demorou na fila do Windows não ganha a prova da impressora (pode ter saído em dois pedaços)', async () => {
  const provada = async (segundos) => {
    let relogio = 0;
    const via = await rastrearJob({ impressora: IMP, documento: 'jv-1-1', agora: () => relogio, sleep: async () => { relogio += 1000; }, runPs: async () => (relogio < segundos * 1000 ? '[{"DocumentName":"jv-1-1","JobStatus":"Printing"}]' : '[]') });
    guarda.provar(IMP, via, true); return via.confirmacao;
  };
  assert.deepEqual([await provada(3), await provada(10)], ['sensor_papel', 'fila_windows']);
});

test('comanda de duas vias: a 1ª falhou no Windows e a 2ª saiu cortada e se repetiu: a API não ouve "impresso" por causa da 2ª', async () => {
  const fila = [{ texto: [1, 2].map((via) => ({ texto: `<div>Pedido 41 via ${via}</div>`, impressora: null })), idprint: 41, confirmar: true }];
  global.fetch = async (url) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ result: (url.includes('cronImpressaoDiretav3') && fila.shift()) || { texto: [] } }), text: async () => '' });
  hooks.durante = async (o) => { if (o.msg.includes('via 1')) throw new Error('Invalid deviceName provided'); papel.estado = o.msg.includes('2ª VIA') ? 'ok' : 'sem'; };
  startWatcher(); await espera(() => guarda.segurando()); stopWatcher();
  papel.estado = 'ok'; await espera(() => !guarda.segurando()); await dorme(600);
  assert.deepEqual([impressos.length, impressos[2].msg.includes('2ª VIA'), paraApi()], [3, true, [[41, 'erro', 'Invalid deviceName provided']]]);
});

test('pausou e retomou no meio de um cupom: continua um laço só', async () => {
  let consultas = 0; let soltar;
  const fila = [31, 32].map((idprint) => ({ texto: [{ texto: `<div>Pedido ${idprint}</div>`, impressora: null }], idprint, confirmar: true }));
  global.fetch = async (url) => { const busca = url.includes('cronImpressaoDiretav3'); consultas += busca; return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ result: (busca && fila.shift()) || { texto: [] } }), text: async () => '' }; };
  hooks.durante = () => new Promise((r) => { soltar = r; });
  startWatcher(); await espera(() => impressos.length === 1);
  stopWatcher(); startWatcher(); stopWatcher(); startWatcher(); await dorme(900);
  assert.deepEqual([consultas, saiu()], [1, ['Pedido 31']], 'ninguém busca outro pedido enquanto este imprime');
  hooks.durante = null; soltar(); await espera(() => impressos.length === 2);
  assert.deepEqual(saiu(), ['Pedido 31', 'Pedido 32']);
  const antes = consultas; await espera(() => consultas > antes + 1); // terminou o 32 e está só buscando
  stopWatcher(); await dorme(1200); const parado = consultas; await dorme(1200); assert.equal(consultas, parado, 'pausado, para de buscar');
  startWatcher(); await espera(() => consultas > parado);
});
