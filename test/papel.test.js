// v5.1 — sensor de papel e guarda dos cupons. Node puro, com uma impressora ESC/POS de mentira na rede (socket de
// verdade): npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-papel-test-'));
for (const v of ['TMPDIR', 'TMP', 'TEMP']) process.env[v] = TMP;
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
Object.defineProperty(process, 'platform', { value: 'win32' }); // o laço só confirma o cupom no Windows

const IMP = 'ELGIN i9(USB)';
const dados = { apiToken: 'tok', apiUrl: 'https://api.test/', idempresa: '3', printer: IMP };
const stub = (nome, exports) => { const f = require.resolve(nome); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
stub('electron', {});
stub('electron-store', class { get(k) { return dados[k] === undefined ? undefined : JSON.parse(JSON.stringify(dados[k])); } set(k, v) { dados[k] = v; } });
const impressos = [];
let durante = null; // o que acontece enquanto o cupom imprime
stub('../core/impressora/imprimirHtml', async (o) => { impressos.push(o); await durante?.(o); return { success: true, jobId: 'x', source: 'teste' }; });

const sensor = require('../core/impressora/sensorPapel');
const guarda = require('../core/impressora/guardaPapel');
const teste = require('../core/impressora/testePapel');
const confirmacao = require('../core/impressora/confirmacao');
const { startWatcher, stopWatcher } = require('../core/api/ticketWatcher');
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
const espera = async (cond, ms = 9000) => { const ate = Date.now() + ms; while (!cond()) { if (Date.now() > ate) throw new Error(`não aconteceu em ${ms} ms: ${cond}`); await dorme(40); } };

// ── impressora de mentira ──────────────────────────────────────────
const papel = { estado: 'ok', muda: false };
const RESPOSTA = { ok: [0x12, 0x12], pouco: [0x1e, 0x12], sem: [0x72, 0x32], tampa: [0x12, 0x16] };
const servidor = net.createServer((s) => {
  s.on('error', () => {});
  s.on('data', (d) => { if (!papel.muda && d[0] === 0x10 && d[1] === 0x04) s.write(Buffer.from([RESPOSTA[papel.estado][d[2] === 4 ? 0 : 1]])); });
});
let canal;
test.before(async () => { await new Promise((r) => servidor.listen(0, '127.0.0.1', r)); canal = { tipo: 'rede', host: '127.0.0.1', porta: servidor.address().port }; });
test.after(() => { stopWatcher(); guarda.parar(); servidor.close(); setTimeout(() => process.exit(), 200).unref(); });
const zerar = () => {
  Object.assign(papel, { estado: 'ok', muda: false }); impressos.length = 0; durante = null;
  dados.sensor_papel = { [IMP]: { canal, lingua: 'escpos' } }; dados.cupons_sem_papel = []; dados.impressao_tardios = [];
};

// ── línguas ────────────────────────────────────────────────────────
test('ESC/POS: papel, pouco papel, sem papel, tampa e lixo', () => {
  const { le } = sensor.LINGUAS.escpos;
  assert.equal(le([[0x12], [0x12]]), 'ok');
  assert.equal(le([[0x1e], [0x12]]), 'pouco');
  assert.equal(le([[0x7e], [0x32]]), 'sem');
  assert.equal(le([[0x12], [0x32]]), 'sem'); // parou por falta de papel (DLE EOT 2)
  assert.equal(le([[0x12], [0x16]]), 'tampa');
  assert.equal(le([[0x72], []]), 'sem'); // a 2ª pergunta sem resposta não atrapalha
  for (const lixo of [[], [0x00], [0xff], [0x20]]) assert.equal(le([lixo, []]), null);
});

test('línguas das marcas (ACBr): Bematech, Daruma e Elgin', () => {
  const { bematech, daruma, elgin } = sensor.LINGUAS;
  assert.deepEqual([[0, 0x90, 0, 0, 0], [0, 0x92, 0, 0, 0], [0, 0x94, 0, 0, 0], [0, 0xb0, 0, 0, 0], [0, 0x10, 0, 0, 0], [0x10]].map((r) => bematech.le([r])), ['ok', 'pouco', 'sem', 'sem', 'tampa', null]);
  assert.deepEqual([[[0x10], [0x10]], [[0x10], [0x11]], [[0x30], [0x10]], [[0x10], [0x12]], [[0x90], []], [[], []]].map((r) => daruma.le(r)), ['ok', 'pouco', 'sem', 'sem', 'tampa', null]);
  assert.deepEqual([[0x09], [0x19], [0x0b], [0x01], []].map((r) => elgin.le([r])), ['ok', 'pouco', 'sem', 'tampa', null]);
});

test('a língua da marca só vai para a impressora da marca', () => {
  assert.deepEqual(sensor.linguasDe('POS-80C'), ['escpos']);
  assert.deepEqual(sensor.linguasDe('Bematech MP-4200 HS'), ['escpos', 'bematech']);
  assert.deepEqual(sensor.linguasDe('Daruma DR800 Spooler'), ['escpos', 'daruma']);
  assert.deepEqual(sensor.linguasDe(IMP), ['escpos', 'elgin']);
});

test('caminho pela porta do Windows', () => {
  assert.deepEqual(sensor.canalDe({ porta: 'COM3:' }), { tipo: 'serial', porta: 'COM3' });
  assert.deepEqual(sensor.canalDe({ porta: 'USB002' }), { tipo: 'usb', porta: 'USB002' });
  assert.deepEqual(sensor.canalDe({ porta: '192.168.1.23', host: '192.168.1.23' }), { tipo: 'rede', host: '192.168.1.23', porta: 9100 });
  for (const porta of ['Bematech_COM3:', 'LPT1:', 'nul:', '\\\\CAIXA\\POS', undefined]) assert.equal(sensor.canalDe({ porta }), null);
});

test('texto do PowerShell vira respostas', () => {
  assert.deepEqual(sensor.lerSaida('12|12;72|32\r\n'), [[[0x12], [0x12]], [[0x72], [0x32]]]);
  assert.deepEqual(sensor.lerSaida('|'), [[[], []]]);
  assert.deepEqual(sensor.lerSaida('00-94-00-00-00'), [[[0, 0x94, 0, 0, 0]]]);
  assert.deepEqual(sensor.lerSaida(''), []);
});

// ── conversa ───────────────────────────────────────────────────────
test('descobre sozinho: porta serial, tenta ESC/POS e depois a língua da marca', async () => {
  zerar();
  const pedidos = [];
  const runPs = async (script) => { pedidos.push(script); if (script.includes('Win32_Printer')) return '{"porta":"COM3:","host":null,"numero":null}'; return script.includes('@(5)') ? '09' : '|'; };
  const r = await sensor.descobrir(IMP, { runPs });
  assert.deepEqual([r.papel, r.lingua, r.canal], ['ok', 'elgin', { tipo: 'serial', porta: 'COM3' }]);
  assert.ok(pedidos[1].includes("SerialPort 'COM3'") && pedidos[1].includes('@(16,4,4)'));
  assert.equal(sensor.confiavel(IMP), false, 'resposta sem assinatura só decide depois do teste sem papel');
  sensor.provar(IMP, true);
  assert.equal(sensor.confiavel(IMP), true);
  sensor.provar(IMP, false);
  assert.equal(sensor.confiavel(IMP), false, 'reprovada no teste: não decide');
});

test('rede: lê de verdade no socket; vale a pior resposta; muda ou desligada = null', async () => {
  zerar();
  for (const e of ['ok', 'pouco', 'sem', 'tampa']) { papel.estado = e; assert.equal(await sensor.ler(IMP), e); }
  papel.estado = 'ok'; setTimeout(() => { papel.estado = 'sem'; }, 250); // ainda imprimindo quando perguntou
  assert.equal(await sensor.ler(IMP, { vezes: 3 }), 'sem');
  papel.muda = true;
  assert.equal(await sensor.ler(IMP), null);
  dados.sensor_papel[IMP].canal = { tipo: 'rede', host: '127.0.0.1', porta: 1 };
  assert.equal(await sensor.ler(IMP), null);
  assert.equal(await sensor.ler('OUTRA'), null);
});

test('não respondeu na abertura: pergunta de novo depois do 1º cupom', async () => {
  zerar(); dados.sensor_papel = {};
  assert.equal(await guarda.saiuInteiro(IMP), null);
  await espera(() => dados.sensor_papel[IMP]);
  const primeira = dados.sensor_papel[IMP].em; await dorme(30);
  await guarda.saiuInteiro(IMP); await dorme(60);
  assert.equal(dados.sensor_papel[IMP].em, primeira, 'e não insiste a cada cupom');
});

test('uma conversa por vez: a leitura espera a impressão soltar', async () => {
  zerar();
  const ordem = [];
  const soltar = await sensor.pegar();
  const leitura = sensor.ler(IMP).then(() => ordem.push('leu'));
  await dorme(120); ordem.push('imprimiu'); soltar(); soltar();
  await leitura;
  assert.deepEqual(ordem, ['imprimiu', 'leu']);
});

test('"2ª VIA" entra no topo e o resto do cupom fica idêntico', () => {
  for (const html of ['<title>jv-1-1</title><style>.a{}</style><div class="a">Pedido</div>', '<!DOCTYPE html><title>jv-1-1</title><html><head></head><body class="x"><p>Pedido</p></body></html>', '<div>só</div>']) {
    const out = guarda.comSegundaVia(html);
    const faixa = /<div style="font-family:Arial.*?papel<\/div><\/div>/.exec(out);
    assert.ok(faixa && faixa[0].includes('2ª VIA'));
    assert.equal(out.replace(faixa[0], ''), html);
    if (html.includes('<body')) assert.ok(out.indexOf('2ª VIA') > out.indexOf('<body'));
  }
});

// ── o laço inteiro ─────────────────────────────────────────────────
function api(fila) {
  const log = { consultas: 0, resultados: [] };
  global.fetch = async (url, o = {}) => {
    const corpo = o.body ? JSON.parse(o.body) : null;
    let result = {};
    if (url.includes('cronImpressaoDiretav3')) { log.consultas += 1; result = fila.shift() || { texto: [] }; } else if (url.includes('impressao/resultado')) log.resultados.push(corpo);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ result }), text: async () => '' };
  };
  return log;
}
const pedido = (idprint) => ({ texto: [{ texto: `<div>Pedido ${idprint}</div>`, impressora: null }], idprint, confirmar: true });

test('acabou no meio: não é impresso, segura a fila, avisa e sai de novo com 2ª VIA (o caso do #94897)', async () => {
  zerar();
  const avisos = [];
  guarda.iniciar({ aoFaltar: (e) => avisos.push(`faltou ${e.papel}`), aoVoltar: () => avisos.push('voltou') });
  await dorme(80);
  assert.equal(sensor.saber(IMP).lingua, 'escpos', 'a descoberta que falha na abertura (impressora desligada) não apaga o que já se sabia');
  const fila = [pedido(1), pedido(2), pedido(3)];
  const log = api(fila);
  durante = async (o) => { if (o.msg.includes('Pedido 2') && !o.msg.includes('2ª VIA')) papel.estado = 'sem'; };
  startWatcher();
  await espera(() => log.resultados.length >= 2);
  assert.deepEqual([log.resultados[0].idprint, log.resultados[0].status, log.resultados[0].confirmacao], [1, 'impresso', 'sensor_papel'], 'com papel: a impressora confirma');
  assert.deepEqual([log.resultados[1].idprint, log.resultados[1].status, log.resultados[1].etapa], [2, 'erro', 'spooler'], 'cortado não é impresso e a API não reentrega');
  assert.match(log.resultados[1].erro, /acabou o papel no meio/);
  await espera(() => guarda.segurando());
  const paradas = log.consultas; await dorme(1300);
  assert.equal(log.consultas, paradas, 'sem papel não busca pedido: o 3 espera no sistema');
  assert.deepEqual([fila.length, impressos.length, avisos], [1, 2, ['faltou sem']]);
  assert.equal(guarda.estado().esperando, 1);

  papel.estado = 'ok';
  await espera(() => log.resultados.some((r) => r.idprint === 3));
  assert.deepEqual(impressos.map((o) => `${/Pedido \d/.exec(o.msg)[0]}${o.msg.includes('2ª VIA') ? ' 2ª VIA' : ''}`), ['Pedido 1', 'Pedido 2', 'Pedido 2 2ª VIA', 'Pedido 3'], 'a 2ª via sai antes dos que esperavam');
  assert.ok(impressos[2].msg.includes('<title>jv-2-1-2via</title>'), 'nome próprio na fila do Windows');
  await espera(() => log.resultados.some((r) => r.idprint === 2 && r.tardio));
  const tardio = log.resultados.find((r) => r.idprint === 2 && r.tardio);
  assert.deepEqual([tardio.status, tardio.confirmacao], ['impresso', 'sensor_papel'], 'a tela troca o erro por impresso');
  assert.deepEqual([avisos, guarda.estado().esperando], [['faltou sem', 'voltou'], 0]);
});

test('sem papel antes do cupom: não corta nenhum e ele sai sem "2ª VIA"', async () => {
  await dorme(600); const usado = impressos.length; papel.estado = 'sem';
  dados.sensor_papel = { [IMP]: { canal, lingua: 'escpos' } };
  assert.equal(await guarda.ler(IMP), 'sem');
  const log = api([pedido(10)]);
  await espera(() => log.resultados.length === 1);
  assert.deepEqual([log.resultados[0].status, impressos.length], ['erro', usado]);
  papel.estado = 'pouco'; // bobina no fim ainda imprime
  await espera(() => impressos.length > usado);
  assert.ok(!impressos.at(-1).msg.includes('2ª VIA') && impressos.at(-1).msg.includes('Pedido 10'));
  await espera(() => !guarda.segurando());
});

test('impressora que não responde: tudo como antes (nunca segura)', async () => {
  papel.muda = true; await dorme(100); const usado = impressos.length;
  dados.sensor_papel = { [IMP]: { canal: null, lingua: null } };
  dados.sensor_papel[IMP].em = new Date().toISOString(); // acabou de tentar: não insiste a cada cupom
  const log = api([pedido(20), pedido(21)]);
  await espera(() => log.resultados.length === 2);
  assert.deepEqual([log.resultados.map((r) => [r.status, r.confirmacao]), impressos.length - usado, guarda.segurando()], [[['impresso', 'indisponivel'], ['impresso', 'indisponivel']], 2, false]);
});

test('sensor travado em "sem papel": a loja manda imprimir assim mesmo', async () => {
  stopWatcher(); await dorme(700); zerar(); papel.estado = 'sem';
  guarda.guardar({ idprint: null, documento: null, impressora: IMP, html: '<div>X</div>', largura: null, cortado: false });
  await guarda.passo(); assert.equal(impressos.length, 0);
  const antes = dados.sensor_papel; guarda.imprimirAssimMesmo(); await guarda.passo();
  assert.deepEqual([impressos.length, guarda.segurando(), guarda.estado().ignorado, dados.sensor_papel], [1, false, true, antes]);
  assert.equal(await guarda.temPapel(IMP), true, 'por 12 h ninguém pergunta');
});

test('impressão pausada pela loja: o guardado também espera', async () => {
  zerar(); dados.impressao_pausadaPeloUsuario = true;
  guarda.guardar({ idprint: null, documento: null, impressora: IMP, html: '<div>Y</div>', largura: null, cortado: false });
  await guarda.passo(); assert.equal(impressos.length, 0);
  dados.impressao_pausadaPeloUsuario = false; await guarda.passo(); assert.equal(impressos.length, 1);
});

test('travou ao reimprimir (pode ter saído): não repete; falhou antes de imprimir: tenta 3 vezes', async () => {
  for (const [travou, vezes] of [[true, 1], [false, 3]]) {
    zerar(); durante = async () => { throw Object.assign(new Error('falhou'), { travou }); };
    guarda.guardar({ idprint: null, documento: null, impressora: IMP, html: '<div>Z</div>', largura: null, cortado: true });
    for (let i = 0; i < 5; i += 1) await guarda.passo();
    assert.deepEqual([impressos.length, guarda.estado().esperando, guarda.segurando()], [vezes, 0, false], `travou=${travou}`);
  }
});

test('cenários da tela: com papel, sem papel, simulação sem mexer na bobina', async () => {
  zerar(); assert.equal((await teste.testar('com_papel')).ok, false, 'aqui não há Windows: diz que não respondeu');
  zerar(); papel.estado = 'sem';
  assert.deepEqual([(await teste.testar('sem_papel')).ok, sensor.saber(IMP).provado], [true, true]);
  papel.estado = 'ok';
  assert.deepEqual([(await teste.testar('sem_papel')).ok, sensor.confiavel(IMP)], [false, false], 'diz que tem papel sem bobina: perde a confiança');
  zerar(); assert.equal((await teste.testar('simular')).ok, true);
  await guarda.passo();
  assert.deepEqual([guarda.segurando(), guarda.estado().simulando, impressos.length], [true, true, 1]);
  await teste.testar('papel_trocado'); await guarda.passo();
  assert.deepEqual([guarda.segurando(), impressos.length, impressos[1].msg.includes('2ª VIA')], [false, 2, true]);
  assert.equal((await teste.testar('inexistente')).ok, false);
});
