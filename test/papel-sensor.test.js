// v5.1 — perguntar à impressora se tem papel: línguas, caminhos, o que se aprende. Node puro: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const m = require('./apoio/impressora-de-mentira');
const sensor = require('../core/impressora/sensorPapel');

const { IMP, dados, papel, zerar, conhecida, dorme } = m;
test.before(m.abrir);
test.after(() => { m.servidor.close(); setTimeout(() => process.exit(), 200).unref(); });

test('ESC/POS: papel, pouco papel, sem papel, tampa e lixo', () => {
  const { le } = sensor.LINGUAS.escpos;
  assert.equal(le([0x12, 0x12]), 'ok');
  assert.equal(le([0x1e, 0x12]), 'pouco');
  assert.equal(le([0x7e, 0x32]), 'sem');
  assert.equal(le([0x12, 0x32]), 'sem'); // parou por falta de papel (DLE EOT 2)
  assert.equal(le([0x12, 0x16]), 'tampa');
  assert.equal(le([0x72]), 'sem'); // só respondeu a primeira
  assert.equal(le([0x52, 0x12]), 'ok'); // falta são os dois bits juntos (ACBr)
  assert.equal(le([0x12, 0x1e]), 'ok'); // "pouco papel" que chegou trocado não é tampa
  for (const lixo of [[], [0x00], [0xff], [0x20], [0x39, 0x36]]) assert.equal(le(lixo), null);
});

test('línguas das marcas (ACBr): Bematech, Daruma e Elgin', () => {
  const { bematech, daruma, elgin } = sensor.LINGUAS;
  assert.deepEqual([[0, 0x90], [0, 0x92], [0, 0x94], [0, 0xb0], [0, 0x10], [0x10], []].map((r) => bematech.le(r)), ['ok', 'pouco', 'sem', 'sem', 'tampa', null, null]);
  assert.deepEqual([[0x10, 0x10], [0x10, 0x11], [0x30, 0x10], [0x10, 0x12], [0x90], [0x10, 0x00], []].map((r) => daruma.le(r)), ['ok', 'pouco', 'sem', 'sem', 'tampa', 'tampa', null]);
  assert.deepEqual([[0x09], [0x19], [0x0b], [0x01], [0x11], [0x13], []].map((r) => elgin.le(r)), ['ok', 'pouco', 'sem', 'tampa', null, null, null], 'XON/XOFF da serial não é resposta');
});

let powershell = 'só com Windows por perto (ou WSL)';
try { execFileSync('powershell.exe', ['-NoProfile', '-Command', '1'], { stdio: 'ignore', timeout: 20000 }); powershell = false; } catch (_e) { /* CI Linux */ }
test('serial: abre na velocidade com que o Windows imprime nela', { skip: powershell }, () => {
  const script = sensor.scriptSerial('COM1', sensor.LINGUAS.escpos, 1, 800);
  const monta = script.slice(script.indexOf('$s = New-Object'), script.indexOf('$s.ReadTimeout')); // só monta a porta, não abre
  const casos = { '115200,n,8,1': '115200 None 8 One', '19200,e,7,2,x': '19200 Even 7 Two', '9600,o,8,1': '9600 Odd 8 One', '': '9600 None 8 One' };
  const ps = Object.keys(casos).map((c) => `$c = @('${c}' -split ','); ${monta} "$($s.BaudRate) $($s.Parity) $($s.DataBits) $($s.StopBits)"`).join('; ');
  assert.deepEqual(execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 30000 }).trim().split(/\r?\n/), Object.values(casos));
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
  assert.deepEqual(sensor.lerSaida('12-12;72-32\r\n'), [[0x12, 0x12], [0x72, 0x32]]);
  assert.deepEqual(sensor.lerSaida(';12;'), [[0x12]]); // volta sem resposta não aparece
  assert.deepEqual(sensor.lerSaida(''), []);
});

// PowerShell de mentira: responde a porta e, pela serial, só na língua da marca (ENQ = 5)
const ps = (porta, largura, pedidos = []) => async (script) => {
  pedidos.push(script);
  if (script.includes('Win32_Printer')) return JSON.stringify({ porta, host: null, numero: null, largura });
  return script.includes('@(5)') ? '09' : '';
};

test('descobre sozinho: porta serial, tenta ESC/POS e depois a língua da marca', async () => {
  dados.sensor_papel = {};
  const pedidos = [];
  const r = await sensor.descobrir(IMP, { runPs: ps('COM3:', 80, pedidos) });
  assert.deepEqual([r.papel, r.lingua, r.canal], ['ok', 'elgin', { tipo: 'serial', porta: 'COM3' }]);
  assert.ok(pedidos[1].includes("SerialPort 'COM3'") && pedidos[1].includes('@(16,4,4,16,4,2)'));
  assert.deepEqual([sensor.confiavel(IMP), sensor.situacao(IMP)], [false, 'responde'], 'sem assinatura própria só decide depois do teste sem papel');
  assert.equal(await sensor.provarSemPapel(IMP, { runPs: async () => '0b;0b' }), 'sem');
  assert.deepEqual([sensor.confiavel(IMP), sensor.situacao(IMP)], [true, 'provado']);
});

test('impressora de escritório não recebe pergunta sozinha; no teste da tela, recebe', async () => {
  delete dados.printer_paper_mm;
  for (const [largura, forcar, fala] of [[210, false, false], [0, false, false], [210, true, true], [58, false, true], [80, false, true]]) {
    dados.sensor_papel = {};
    const pedidos = [];
    const r = await sensor.descobrir('Laser da sala', { runPs: ps('USB001', largura, pedidos), forcar });
    assert.equal(pedidos.length > 1, fala, `papel de ${largura} mm, forçar=${forcar}`);
    if (!fala) assert.match(r.motivo, /não parece impressora de cupom/);
  }
  dados.printer_paper_mm = 80;
});

test('desligada na abertura não esquece o que já sabia; trocou de porta, esquece', async () => {
  conhecida({ canal: { tipo: 'serial', porta: 'COM3' } });
  const muda = (porta) => async (script) => (script.includes('Win32_Printer') ? JSON.stringify({ porta, largura: 80 }) : '');
  assert.deepEqual((await sensor.descobrir(IMP, { runPs: muda('COM3:') })).canal, { tipo: 'serial', porta: 'COM3' });
  assert.equal(sensor.situacao(IMP), 'provado');
  const frio = await sensor.descobrir(IMP, { runPs: async () => { throw new Error('PowerShell frio'); } });
  assert.deepEqual([frio.canal, sensor.situacao(IMP)], [null, 'provado'], 'canal null: quem não respondeu foi o Windows');
  const lixo = async (script) => (script.includes('Win32_Printer') ? JSON.stringify({ porta: 'COM3:', largura: 80 }) : (script.includes('@(5)') && '09') || '');
  assert.deepEqual([(await sensor.descobrir(IMP, { runPs: lixo })).papel, sensor.saber(IMP).lingua], [null, 'escpos'], 'lixo de quem está ligando não vira outra língua');
  await sensor.descobrir(IMP, { runPs: muda('COM7:') });
  assert.equal(sensor.situacao(IMP), 'nao_responde');
});

test('só decide depois do teste sem papel da tela: antes, nem dizendo que tem e que falta', async () => {
  zerar(); conhecida({ viuPapel: false, viuFalta: false });
  papel.estado = 'sem'; assert.equal(await sensor.ler(IMP), 'sem');
  assert.equal(await sensor.provarSemPapel(IMP), null, 'a que nunca disse que tem papel nem faz o teste: pararia a loja');
  papel.estado = 'ok'; await sensor.ler(IMP);
  papel.estado = 'sem'; await sensor.ler(IMP);
  assert.deepEqual([sensor.confiavel(IMP), sensor.situacao(IMP)], [false, 'responde']);
  assert.equal(await sensor.provarSemPapel(IMP), 'sem');
  assert.deepEqual([sensor.confiavel(IMP), sensor.situacao(IMP)], [true, 'provado']);
});

test('rede: lê de verdade no socket; vale a pior resposta; muda ou desligada = null', async () => {
  zerar();
  for (const e of ['ok', 'pouco', 'sem', 'tampa']) { papel.estado = e; assert.equal(await sensor.ler(IMP), e); }
  papel.estado = 'ok'; setTimeout(() => { papel.estado = 'sem'; }, 300); // ainda imprimindo quando perguntou
  assert.equal(await sensor.ler(IMP, { vezes: 2 }), 'sem');
  papel.muda = true;
  assert.equal(await sensor.ler(IMP), null);
  dados.sensor_papel[IMP].canal = { tipo: 'rede', host: '127.0.0.1', porta: 1 };
  assert.equal(await sensor.ler(IMP), null);
  assert.equal(await sensor.ler('OUTRA'), null);
});

test('a que fica calada sem papel: o teste aprende, e o silêncio passa a valer como falta', async () => {
  zerar(); conhecida({ viuFalta: false });
  papel.muda = true;
  assert.equal(await sensor.provarSemPapel(IMP), 'calada');
  assert.equal(sensor.situacao(IMP), 'provado');
  assert.equal(await sensor.ler(IMP), 'sem');
  setTimeout(() => { papel.muda = false; }, 1200); // calou só porque estava imprimindo
  assert.equal(await sensor.ler(IMP), 'ok');
  dados.sensor_papel[IMP].canal = { tipo: 'rede', host: '127.0.0.1', porta: 1 };
  assert.equal(await sensor.ler(IMP), null, 'nem deu para falar com ela: não é falta de papel');
});

test('teste sem papel: a que diz que tem papel perde a confiança até passar; a que passou, a loja liga e desliga', async () => {
  zerar();
  assert.equal(await sensor.provarSemPapel(IMP), 'ok');
  assert.deepEqual([sensor.confiavel(IMP), sensor.situacao(IMP)], [false, 'desligado']);
  sensor.usar(IMP, true); assert.deepEqual([sensor.confiavel(IMP), sensor.situacao(IMP)], [false, 'responde']);
  papel.estado = 'sem'; await sensor.provarSemPapel(IMP); assert.equal(sensor.confiavel(IMP), true);
  sensor.usar(IMP, false); assert.equal(sensor.confiavel(IMP), false);
  sensor.usar(IMP, true); assert.equal(sensor.confiavel(IMP), true);
  dados.sensor_papel = {}; assert.equal(await sensor.provarSemPapel(IMP), null, 'sem o teste 1 não há o que provar');
});

test('falta dita uma vez só pode ser ruído: pergunta de novo antes de acreditar', async () => {
  for (const [roteiro, vezes, depois, esperado] of [
    [['tampa'], 1, 'ok', 'ok'], [['ok', 'sem', 'ok', 'ok'], 4, 'ok', 'ok'], // ruído
    [['ok', 'ok', 'ok', 'sem'], 4, 'sem', 'sem'], [['ok', 'tampa', 'tampa', 'ok'], 4, 'ok', 'tampa'], [['sem', 'cala'], 1, 'ok', 'sem'], // falta de verdade
  ]) {
    zerar(); Object.assign(papel, { roteiro: [...roteiro], estado: depois });
    assert.equal(await sensor.ler(IMP, { vezes, confirma: true }), esperado, `${roteiro} depois ${depois}`);
  }
  zerar(); papel.roteiro = ['tampa']; assert.equal(await sensor.ler(IMP), 'tampa', 'enquanto segura a fila não precisa: a próxima volta pergunta');
});

test('PowerShell que não morre (driver travado): quem espera a vez da impressora é solto', async (t) => {
  const cp = require('child_process');
  const { execFile } = cp; cp.execFile = () => {}; // nunca chama de volta
  const arq = require.resolve('../core/utils/powershell'); const guardado = require.cache[arq]; delete require.cache[arq];
  const { runPowerShell } = require('../core/utils/powershell');
  cp.execFile = execFile; require.cache[arq] = guardado;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const preso = runPowerShell('x', 4000);
  t.mock.timers.tick(7000);
  await assert.rejects(preso, /PowerShell preso/);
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
