// v5.1 — os cupons guardados quando algo dá errado no meio: sensor que mente, impressora que cala, troca, queda. Node puro: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('./apoio/impressora-de-mentira');
const sensor = require('../core/impressora/sensorPapel');
const guarda = require('../core/impressora/guardaPapel');
const { decidirTardios, enviarHeartbeat } = require('../core/impressora/confirmacao');

const { IMP, dados, impressos, hooks, papel, zerar, dorme, espera } = m;
global.fetch = async () => { throw new Error('sem rede no teste'); };
test.before(m.abrir);
test.beforeEach(() => { zerar(); guarda.voltarAPerguntar(); });
test.after(() => { guarda.parar(); m.servidor.close(); setTimeout(() => process.exit(), 200).unref(); });

const saiu = () => impressos.map((o) => `${/Pedido \d+/.exec(o.msg)[0]}${o.msg.includes('2ª VIA') ? ' 2ª VIA' : ''}`);
const cupom = (mais) => ({ idprint: null, documento: null, impressora: IMP, html: '<div>Pedido 9</div>', vias: 0, ...mais });
const paraApi = () => decidirTardios(dados.impressao_tardios, new Map(), Date.now()).envios; // o que a API vai ouvir destes cupons

test('comanda de duas vias: uma falhou, a API ouve erro (e não "impresso" da outra)', async () => {
  hooks.durante = async (o) => { if (o.msg.includes('via A')) throw new Error('Invalid deviceName provided'); };
  guarda.guardar(cupom({ idprint: 7, html: '<div>Pedido 7 via A</div>' })); guarda.guardar(cupom({ idprint: 7, html: '<div>Pedido 7 via B</div>' }));
  for (let i = 0; i < 6; i += 1) await guarda.passo();
  assert.deepEqual([guarda.segurando(), impressos.at(-1).msg.includes('via B')], [false, true]);
  assert.deepEqual(paraApi().map((e) => [e.idprint, e.status, e.erro]), [[7, 'erro', 'Invalid deviceName provided']]);
});

test('diz que tem papel parada e que acabou logo depois de imprimir: não reimprime sem fim', async () => {
  hooks.durante = async () => { papel.estado = 'tampa'; };
  await hooks.durante(); assert.equal(await guarda.saiuInteiro(IMP), false); // a 1ª via, pelo laço
  guarda.guardar(cupom({ idprint: 5, vias: 1 })); guarda.guardar(cupom({ html: '<div>Pedido 6</div>' }));
  for (let i = 0; i < 5; i += 1) { papel.estado = 'ok'; await guarda.passo(); }
  assert.deepEqual([saiu(), guarda.segurando(), guarda.estado().ignorado], [['Pedido 9 2ª VIA', 'Pedido 9 2ª VIA', 'Pedido 6'], false, true]);
  assert.match(paraApi()[0].erro, /confira se este cupom saiu/);
});

test('calou enquanto segurava (tampa aberta, desligada): continua segurando e a tela pede para conferir', async (t) => {
  papel.estado = 'sem'; guarda.guardar(cupom()); papel.muda = true;
  await guarda.passo(); assert.equal(guarda.estado().muda, false);
  const { now } = Date; t.mock.method(Date, 'now', () => now() + 5 * 60 * 1000);
  await guarda.passo(); assert.deepEqual([impressos.length, guarda.segurando(), guarda.estado().muda], [0, true, true], 'nem depois de 5 min manda cupom para impressora que não responde');
  let sinal; t.mock.method(global, 'fetch', async (_u, o) => { sinal = JSON.parse(o.body); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }; });
  await enviarHeartbeat(); assert.deepEqual([sinal.sem_papel, sinal.esperando_papel, sinal.sensor], ['muda', 1, 'provado'], 'a tela Pedidos fica sabendo');
  Object.assign(papel, { muda: false, estado: 'ok' }); await guarda.passo();
  assert.deepEqual([impressos.length, guarda.segurando(), guarda.estado().muda], [1, false, false]);
});

test('calou logo depois de um guardado: não manda o próximo sem perguntar', async () => {
  guarda.guardar(cupom()); guarda.guardar(cupom({ html: '<div>Pedido 10</div>' }));
  hooks.durante = async (o) => { papel.muda = o.msg.includes('Pedido 9'); };
  await guarda.passo(); await guarda.passo(); assert.deepEqual([saiu(), guarda.segurando()], [['Pedido 9'], true]);
  papel.muda = false; await guarda.passo(); assert.deepEqual([saiu(), guarda.segurando()], [['Pedido 9', 'Pedido 10'], false]);
});

test('trocou de impressora com cupom esperando: ele sai na nova', async () => {
  papel.estado = 'sem'; guarda.guardar(cupom());
  await guarda.passo(); assert.equal(impressos.length, 0);
  dados.printer = 'NOVA'; guarda.trocarImpressora(IMP, 'NOVA');
  await espera(() => !guarda.segurando());
  assert.deepEqual(impressos.map((o) => o.printerName), ['NOVA']);
});

test('cupom que chega enquanto os guardados saem não fica esquecido; app que fecha no meio não perde a conta das vias', async () => {
  guarda.guardar(cupom());
  hooks.durante = async (o) => { if (!o.msg.includes('Pedido 9')) return; assert.equal(dados.cupons_sem_papel[0].vias, 1); guarda.guardar(cupom({ html: '<div>Pedido 10</div>' })); };
  await guarda.passo();
  assert.deepEqual([saiu(), guarda.segurando(), dados.cupons_sem_papel], [['Pedido 9', 'Pedido 10'], false, []]);
});

test('a janela de aviso quebrou: a fila anda do mesmo jeito', async () => {
  const quebra = () => { throw new Error('janela fechou'); };
  guarda.iniciar({ aoFaltar: quebra, aoVoltar: quebra, aoAcabar: quebra });
  guarda.guardar(cupom()); papel.estado = 'pouco'; await guarda.passo();
  assert.deepEqual([impressos.length, guarda.segurando()], [1, false]);
  guarda.iniciar({ aoFaltar() {}, aoVoltar() {}, aoAcabar() {} });
});

test('ensaio da tela: o pedido de verdade que estava saindo não vira 2ª via', async () => {
  guarda.simular('sem'); assert.equal(await guarda.saiuInteiro(IMP), null);
  guarda.simular(null); assert.equal(await guarda.saiuInteiro(IMP), true);
});
