// v5.1 — o laço de impressão com o sensor: não corta cupom, segura a fila, reimprime com 2ª VIA e avisa a API. O laço
// é o de verdade; só a impressão, a API e o Windows são de mentira. Node puro: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('./apoio/impressora-de-mentira');
const sensor = require('../core/impressora/sensorPapel');
const guarda = require('../core/impressora/guardaPapel');
const { startWatcher, stopWatcher, isPrinting } = require('../core/api/ticketWatcher');
const { enviarHeartbeat } = require('../core/impressora/confirmacao');

const { IMP, dados, impressos, hooks, papel, zerar, conhecida, dorme, espera } = m;
test.before(m.abrir);
test.after(() => { stopWatcher(); guarda.parar(); m.servidor.close(); setTimeout(() => process.exit(), 200).unref(); });

function api(fila) {
  const log = { consultas: 0, resultados: [], sinais: [], normais: () => log.resultados.filter((r) => !r.tardio) };
  global.fetch = async (url, o = {}) => {
    const corpo = o.body ? JSON.parse(o.body) : null;
    let result = {};
    if (url.includes('cronImpressaoDiretav3')) { log.consultas += 1; result = fila.shift() || { texto: [] }; } else if (url.includes('impressao/resultado')) log.resultados.push(corpo); else if (url.includes('impressao/heartbeat')) log.sinais.push(corpo);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ result }), text: async () => '' };
  };
  return log;
}
const pedido = (idprint) => ({ texto: [{ texto: `<div>Pedido ${idprint}</div>`, impressora: null }], idprint, confirmar: true });
const saiu = () => impressos.map((o) => `${/Pedido \d+/.exec(o.msg)[0]}${o.msg.includes('2ª VIA') ? ' 2ª VIA' : ''}`);

test('acabou no meio: não é impresso, segura a fila, avisa e sai de novo com 2ª VIA (o caso do #94897)', async () => {
  zerar();
  const avisos = [];
  guarda.iniciar({ aoFaltar: (e) => avisos.push(`faltou ${e.papel}`), aoVoltar: () => avisos.push('voltou'), aoAcabar: () => avisos.push('acabando') });
  await dorme(80);
  assert.equal(sensor.situacao(IMP), 'provado', 'a descoberta que falha na abertura não apaga o que já se sabia');
  const fila = [pedido(1), pedido(2), pedido(3)];
  const log = api(fila);
  hooks.durante = async (o) => { if (o.msg.includes('Pedido 2') && !o.msg.includes('2ª VIA')) papel.estado = 'sem'; };
  startWatcher();
  await espera(() => log.resultados.length >= 2, 12000);
  assert.deepEqual([log.resultados[0].idprint, log.resultados[0].status, log.resultados[0].confirmacao], [1, 'impresso', 'sensor_papel'], 'com papel: a impressora confirma');
  assert.deepEqual([log.resultados[1].idprint, log.resultados[1].status, log.resultados[1].etapa], [2, 'erro', 'spooler'], 'cortado não é impresso e a API não reentrega');
  assert.match(log.resultados[1].erro, /acabou o papel no meio/);
  await espera(() => guarda.segurando());
  const paradas = log.consultas; await dorme(1300);
  assert.equal(log.consultas, paradas, 'sem papel não busca pedido: o 3 espera no sistema');
  assert.deepEqual([fila.length, impressos.length, avisos], [1, 2, ['faltou sem']]);
  assert.deepEqual([guarda.estado().esperando, isPrinting()], [1, true], 'com cupom esperando, a atualização do app também espera');
  await enviarHeartbeat();
  assert.deepEqual([log.sinais.at(-1).sensor, log.sinais.at(-1).sem_papel, log.sinais.at(-1).esperando_papel], ['provado', 'sem', 1], 'a tela Pedidos fica sabendo');
  dados.impressao_pausadaPeloUsuario = true; await enviarHeartbeat(); dados.impressao_pausadaPeloUsuario = false;
  assert.deepEqual([log.sinais.at(-1).pausada, log.sinais.at(-1).sem_papel], [true, null], 'pausada pela loja: não é falta de papel que segura');

  papel.estado = 'ok';
  await espera(() => log.resultados.some((r) => r.idprint === 3), 20000);
  assert.deepEqual(saiu(), ['Pedido 1', 'Pedido 2', 'Pedido 2 2ª VIA', 'Pedido 3'], 'a 2ª via sai antes dos que esperavam');
  assert.ok(impressos[2].msg.includes('<title>jv-2-1-2via</title>'), 'nome próprio na fila do Windows');
  await espera(() => log.resultados.some((r) => r.idprint === 2 && r.tardio));
  const tardio = log.resultados.find((r) => r.idprint === 2 && r.tardio);
  assert.deepEqual([tardio.status, tardio.confirmacao], ['impresso', 'sensor_papel'], 'a tela troca o erro por impresso');
  assert.deepEqual([avisos, guarda.estado().esperando], [['faltou sem', 'voltou'], 0]);
  await enviarHeartbeat();
  assert.deepEqual([log.sinais.at(-1).sem_papel, log.sinais.at(-1).esperando_papel], [null, 0], 'e fica sabendo que voltou');

  // sem papel ANTES do cupom: não corta nenhum e ele sai sem "2ª VIA"
  hooks.durante = null; papel.estado = 'sem'; impressos.length = 0;
  assert.equal(await guarda.ler(IMP), 'sem');
  const log2 = api([pedido(10)]);
  await espera(() => log2.normais().length === 1);
  assert.deepEqual([log2.normais()[0].status, impressos.length], ['erro', 0]);
  papel.estado = 'pouco'; // bobina no fim ainda imprime, e avisa uma vez só
  await espera(() => !guarda.segurando(), 15000);
  assert.deepEqual([saiu(), avisos], [['Pedido 10'], ['faltou sem', 'voltou', 'faltou sem', 'acabando', 'voltou']]);

  // loja que ainda não fez o teste sem papel: tudo como na 5.0, nem com a impressora dizendo que acabou, e sem perguntar nada
  conhecida({ viuFalta: false }); Object.assign(papel, { estado: 'sem', perguntas: 0 }); impressos.length = 0;
  const log3 = api([pedido(11), pedido(12), pedido(13)]);
  await espera(() => log3.normais().length === 3, 40000); // cada cupom abre um PowerShell de verdade, onde houver
  assert.deepEqual(log3.normais().map((r) => [r.status, r.confirmacao]), Array(3).fill(['impresso', 'indisponivel']));
  assert.deepEqual([saiu(), guarda.segurando(), papel.perguntas, avisos.length], [['Pedido 11', 'Pedido 12', 'Pedido 13'], false, 0, 5]);

  // impressora que não responde: tudo como antes (nunca segura)
  papel.muda = true; dados.sensor_papel = { [IMP]: { canal: null, lingua: null, em: new Date().toISOString() } }; impressos.length = 0;
  const log4 = api([pedido(20), pedido(21)]);
  await espera(() => log4.normais().length === 2, 40000);
  assert.deepEqual([log4.normais().map((r) => [r.status, r.confirmacao]), saiu(), guarda.segurando()], [[['impresso', 'indisponivel'], ['impresso', 'indisponivel']], ['Pedido 20', 'Pedido 21'], false]);
  stopWatcher(); await dorme(700);
});

test('o laço que caiu por um erro volta com pausar e retomar, como na 5.0', async (t) => {
  zerar();
  const log = api([{ get texto() { throw new Error('resposta estragada'); } }, pedido(30)]);
  const quebrado = t.mock.method(require('../core/utils/logger'), 'error', () => { throw new Error('nem o log grava'); });
  await assert.rejects(startWatcher(), /nem o log grava/);
  quebrado.mock.restore();
  stopWatcher(); startWatcher();
  await espera(() => log.normais().length === 1, 40000);
  assert.deepEqual(saiu(), ['Pedido 30']);
  stopWatcher(); await dorme(700);
});
