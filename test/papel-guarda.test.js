// v5.1 — os cupons guardados por falta de papel e os cenários da tela Papel. Node puro: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('./apoio/impressora-de-mentira');
const sensor = require('../core/impressora/sensorPapel');
const guarda = require('../core/impressora/guardaPapel');
const teste = require('../core/impressora/testePapel');

const { IMP, dados, impressos, hooks, papel, zerar, dorme, espera } = m;
test.before(m.abrir);
test.after(() => { guarda.parar(); m.servidor.close(); setTimeout(() => process.exit(), 200).unref(); });

const saiu = () => impressos.map((o) => `${/Pedido \d+/.exec(o.msg)[0]}${o.msg.includes('2ª VIA') ? ' 2ª VIA' : ''}`);

test('"2ª VIA" entra no topo e o resto do cupom fica idêntico', () => {
  for (const html of ['<title>jv-1-1</title><style>.a{}</style><div class="a">Pedido</div>', '<!DOCTYPE html><title>jv-1-1</title><html><head></head><body class="x"><p>Pedido</p></body></html>', '<div>só</div>']) {
    const out = guarda.comSegundaVia(html);
    const faixa = /<div style="white-space:normal.*?FEITO<\/div><\/div>/.exec(out);
    assert.ok(faixa && faixa[0].includes('2ª VIA'));
    assert.equal(out.replace(faixa[0], ''), html);
    for (const antes of ['<body', '</style>', '</title>']) assert.ok(out.indexOf('2ª VIA') > out.indexOf(antes));
  }
});

const cupom = (mais) => ({ idprint: null, documento: null, impressora: IMP, html: '<div>Pedido 9</div>', largura: null, cortado: false, ...mais });

test('não respondeu na abertura: pergunta de novo depois do 1º cupom, e não insiste a cada cupom', async () => {
  zerar(); dados.sensor_papel = {};
  assert.equal(await guarda.saiuInteiro(IMP), null);
  await espera(() => dados.sensor_papel[IMP]);
  const primeira = dados.sensor_papel[IMP].em; await dorme(30);
  await guarda.saiuInteiro(IMP); await dorme(60);
  assert.equal(dados.sensor_papel[IMP].em, primeira);
});

test('sensor travado em "sem papel": a loja manda imprimir assim mesmo', async () => {
  zerar(); papel.estado = 'sem';
  guarda.guardar(cupom());
  await guarda.passo(); assert.equal(impressos.length, 0);
  guarda.imprimirAssimMesmo(); await guarda.passo();
  assert.deepEqual([impressos.length, guarda.segurando(), guarda.estado().ignorado], [1, false, true]);
  assert.equal(await guarda.temPapel(IMP), true, 'por 12 h não segura mais');
  assert.equal(await guarda.saiuInteiro(IMP), null);
  papel.estado = 'ok'; assert.equal(await guarda.saiuInteiro(IMP), true, 'disse que tem papel: não estava travado, volta a valer');
  assert.equal(guarda.estado().ignorado, false);
});

test('impressão pausada pela loja: o guardado também espera', async () => {
  zerar(); dados.impressao_pausadaPeloUsuario = true;
  guarda.guardar(cupom());
  await guarda.passo(); assert.equal(impressos.length, 0);
  dados.impressao_pausadaPeloUsuario = false; await guarda.passo(); assert.equal(impressos.length, 1);
});

test('travou ao reimprimir (pode ter saído): não repete; falhou antes de imprimir: tenta 3 vezes', async () => {
  for (const [travou, vezes] of [[true, 1], [false, 3]]) {
    zerar(); hooks.durante = async () => { throw Object.assign(new Error('falhou'), { travou }); };
    guarda.guardar(cupom({ cortado: true }));
    for (let i = 0; i < 5; i += 1) await guarda.passo();
    assert.deepEqual([impressos.length, guarda.estado().esperando, guarda.segurando()], [vezes, 0, false], `travou=${travou}`);
  }
});

test('acaba o papel de novo na 2ª via: tenta outra vez, com a faixa', async () => {
  zerar(); hooks.durante = async () => { papel.estado = impressos.length === 1 ? 'tampa' : 'ok'; };
  guarda.guardar(cupom());
  await guarda.passo(); assert.deepEqual([guarda.segurando(), saiu()], [true, ['Pedido 9']]);
  papel.estado = 'ok'; await guarda.passo();
  assert.deepEqual([guarda.segurando(), saiu()], [false, ['Pedido 9', 'Pedido 9 2ª VIA']]);
});

test('cenários da tela Papel', async () => {
  zerar(); dados.sensor_papel = {};
  assert.match((await teste.testar('com_papel')).texto, /não respondeu/, 'aqui não há Windows');
  zerar(); papel.estado = 'sem';
  assert.deepEqual([(await teste.testar('sem_papel')).ok, sensor.situacao(IMP)], [true, 'provado']);
  papel.estado = 'ok';
  assert.deepEqual([(await teste.testar('sem_papel')).ok, sensor.confiavel(IMP)], [false, false], 'diz que tem papel sem bobina: perde a confiança');

  zerar(); hooks.durante = async () => { if (impressos.length === 1) papel.estado = 'tampa'; };
  assert.deepEqual([(await teste.testar('acabar_no_meio')).ok, guarda.segurando()], [true, true]);
  assert.equal((await teste.testar('com_papel')).ok, false, 'com pedido esperando papel, não testa');
  papel.estado = 'ok'; await guarda.passo();
  assert.deepEqual([guarda.segurando(), impressos.length, impressos[1].msg.includes('2ª VIA')], [false, 2, true]);

  zerar(); assert.equal((await teste.testar('simular')).ok, true);
  await guarda.passo();
  assert.deepEqual([guarda.segurando(), guarda.estado().simulando, impressos.length], [true, true, 1]);
  await teste.testar('papel_trocado'); await guarda.passo();
  assert.deepEqual([guarda.segurando(), impressos.length, impressos[1].msg.includes('2ª VIA')], [false, 2, true]);
  for (const nada of ['inexistente', 'constructor', undefined]) assert.equal((await teste.testar(nada)).ok, false);
});
