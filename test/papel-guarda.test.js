// v5.1 — os cupons guardados por falta de papel e os cenários da tela Papel. Node puro: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('./apoio/impressora-de-mentira');
const sensor = require('../core/impressora/sensorPapel');
const guarda = require('../core/impressora/guardaPapel');
const teste = require('../core/impressora/testePapel');
const { decidirTardios } = require('../core/impressora/confirmacao');

const { IMP, dados, impressos, hooks, papel, zerar, dorme, espera } = m;
global.fetch = async () => { throw new Error('sem rede no teste'); };
test.before(m.abrir);
test.beforeEach(() => { zerar(); guarda.voltarAPerguntar(); });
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

const cupom = (mais) => ({ idprint: null, documento: null, impressora: IMP, html: '<div>Pedido 9</div>', vias: 0, ...mais });
const paraApi = () => decidirTardios(dados.impressao_tardios, new Map(), Date.now()).envios; // o que a API vai ouvir destes cupons

test('não respondeu na abertura: pergunta de novo depois do 1º cupom, e só (quem não sabe responder não atrasa a loja)', async (t) => {
  const perguntou = []; t.mock.method(sensor, 'descobrir', async (impressora) => { perguntou.push(impressora); return { papel: null, canal: null }; });
  for (let i = 0; i < 4; i += 1) assert.equal(await guarda.saiuInteiro('NUNCA RESPONDEU'), null);
  assert.deepEqual(perguntou, ['NUNCA RESPONDEU']);
  assert.equal(await guarda.temPapel('NUNCA RESPONDEU'), true);
});

test('sensor de "pouco papel" que pisca com a bobina balançando: avisa uma vez', async () => {
  let vezes = 0; guarda.iniciar({ aoAcabar: () => { vezes += 1; } });
  for (const e of ['pouco', 'ok', 'pouco', 'ok', 'pouco']) { papel.estado = e; await guarda.ler(IMP); }
  assert.equal(vezes, 1);
});

test('sensor travado em "sem papel": a loja manda imprimir assim mesmo', async () => {
  zerar(); papel.estado = 'sem';
  guarda.guardar(cupom());
  await guarda.passo(); assert.equal(impressos.length, 0);
  guarda.imprimirAssimMesmo(); await guarda.passo();
  assert.deepEqual([impressos.length, guarda.segurando(), guarda.estado().ignorado], [1, false, true]);
  assert.equal(await guarda.temPapel(IMP), true, 'por 12 h não segura mais');
  papel.estado = 'ok'; assert.equal(await guarda.saiuInteiro(IMP), null, 'nem que ele diga que tem papel uma vez: quem mente às vezes seguraria de novo');
  assert.equal(guarda.estado().ignorado, true);
  await teste.testar('com_papel'); assert.equal(guarda.estado().ignorado, false, 'o teste 1 volta a perguntar');
});

test('impressão pausada pela loja: o guardado também espera, até no meio da soltura', async () => {
  dados.impressao_pausadaPeloUsuario = true;
  guarda.guardar(cupom()); guarda.guardar(cupom({ html: '<div>Pedido 10</div>' }));
  await guarda.passo(); assert.equal(impressos.length, 0);
  dados.impressao_pausadaPeloUsuario = false; hooks.durante = async () => { dados.impressao_pausadaPeloUsuario = true; };
  await guarda.passo(); assert.deepEqual([saiu(), guarda.segurando()], [['Pedido 9'], true]);
  dados.impressao_pausadaPeloUsuario = false; await guarda.passo(); assert.deepEqual([saiu(), guarda.segurando()], [['Pedido 9', 'Pedido 10'], false]);
});

test('travou ao reimprimir (pode ter saído): não repete; falhou antes de imprimir: tenta 3 vezes', async () => {
  for (const [travou, vezes] of [[true, 1], [false, 3]]) {
    zerar(); hooks.durante = async () => { throw Object.assign(new Error('falhou'), { travou }); };
    guarda.guardar(cupom({ idprint: 9, vias: 1 }));
    for (let i = 0; i < 5; i += 1) await guarda.passo();
    assert.deepEqual([impressos.length, guarda.estado().esperando, guarda.segurando()], [vezes, 0, false], `travou=${travou}`);
    assert.deepEqual(paraApi().map((e) => [e.idprint, e.status, e.erro]), [[9, 'erro', 'falhou']], 'a loja fica sabendo por que não saiu');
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
