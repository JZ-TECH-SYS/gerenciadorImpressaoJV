// v5.0 — limpeza do motor do MyZap que a 4.x baixava (core/limparMyZap.js), em pastas descartáveis:
//   npm test   (node --test test/*.test.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-printer-test-'));
process.env.TMPDIR = TMP;
process.env.TMP = TMP;
process.env.TEMP = TMP;
process.env.LOCALAPPDATA = TMP; // onde a 4.x punha o motor no Windows…
process.env.XDG_DATA_HOME = TMP; // …e no Linux
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const storeData = {};
const stub = (nome, exports) => {
  const arquivo = require.resolve(nome);
  require.cache[arquivo] = { id: arquivo, filename: arquivo, loaded: true, exports };
};
stub('electron', {});
stub('electron-store', class {
  get(k) { return storeData[k]; }
  set(k, v) { storeData[k] = v; }
  delete(k) { delete storeData[k]; }
  get store() { return storeData; }
});

const { limparMyZap, pastasDoMotor, baseDoMotor } = require('../core/limparMyZap');

const criar = (...partes) => {
  const arquivo = path.join(TMP, ...partes);
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  fs.writeFileSync(arquivo, 'x');
};
const existe = (...partes) => fs.existsSync(path.join(TMP, ...partes));

test('baseDoMotor: o mesmo lugar onde a 4.x instalava o motor', () => {
  assert.equal(baseDoMotor('win32', { LOCALAPPDATA: 'L' }, 'H'), path.join('L', 'jv-printer'));
  assert.equal(baseDoMotor('win32', {}, 'H'), path.join('H', 'AppData', 'Local', 'jv-printer'));
  assert.equal(baseDoMotor('linux', { XDG_DATA_HOME: 'X' }, 'H'), path.join('X', 'jv-printer'));
  assert.equal(baseDoMotor('linux', {}, 'H'), path.join('H', '.local', 'share', 'jv-printer'));
});

test('pastasDoMotor: só as pastas myzap*; o diretório salvo só conta se ele mesmo se chama "myzap"', () => {
  const base = path.join(TMP, 'jv-printer');
  const nomes = (lista) => lista.map((p) => path.relative(TMP, p));
  const padrao = ['myzap', 'myzap-data', 'myzap-packs', 'myzap.old', 'myzap.staging', 'myzap.broken',
    'myzap.rescue-data', 'myzap.code-backup'].map((n) => path.join('jv-printer', n));
  assert.deepEqual(nomes(pastasDoMotor('', base)), padrao);
  assert.deepEqual(nomes(pastasDoMotor(path.join(base, 'myzap'), base)), padrao, 'o padrão não duplica');
  assert.deepEqual(nomes(pastasDoMotor(path.join(TMP, 'D', 'MyZap'), base)).slice(8, 10),
    [path.join('D', 'myzap'), path.join('D', 'myzap-data')]);
  for (const estranho of [path.parse(TMP).root, TMP, path.join(TMP, 'Documentos'), path.join('relativo', 'myzap')]) {
    assert.deepEqual(nomes(pastasDoMotor(estranho, base)), padrao, `não pode entrar: ${estranho}`);
  }
});

test('limparMyZap: some o motor e as chaves do MyZap; config, impressão e o resto ficam', { skip: process.platform === 'darwin' }, async () => {
  criar('jv-printer', 'myzap', 'node', 'node.exe');
  criar('jv-printer', 'myzap-data', '.env');
  criar('jv-printer', 'myzap-packs', 'myzap-pack-win32-x64.zip');
  criar('jv-printer', 'myzap.old', 'index.js');
  criar('jv-printer', 'outra', 'fica.txt');
  criar('jv-printer', 'config.json');
  criar('D', 'myzap', 'package.json');
  criar('D', 'myzap-data', '.env');
  criar('D', 'fica.txt');
  Object.assign(storeData, {
    apiUrl: 'https://api.test/', idempresa: '3', printer: 'EPSON', impressao_tardios: [],
    token_computador: { cifrado: true, valor: 'abc' },
    myzap_diretorio: path.join(TMP, 'D', 'myzap'), myzap_sessionKey: 's', myzap_apiToken: 't',
    myzap_envioPausadoPeloUsuario: true, clickexpress_queueToken: 'q', clickexpress_apiUrl: 'u',
    myzap_migracaoOfertaAt: 123,
  });

  await limparMyZap(path.join(TMP, 'config-do-app'));

  for (const p of [['jv-printer', 'myzap'], ['jv-printer', 'myzap-data'], ['jv-printer', 'myzap-packs'],
    ['jv-printer', 'myzap.old'], ['D', 'myzap'], ['D', 'myzap-data']]) {
    assert.equal(existe(...p), false, `ficou ${p.join('/')}`);
  }
  for (const p of [['jv-printer', 'outra', 'fica.txt'], ['jv-printer', 'config.json'], ['D', 'fica.txt']]) {
    assert.equal(existe(...p), true, `sumiu ${p.join('/')}`);
  }
  assert.deepEqual(Object.keys(storeData).sort(), ['apiUrl', 'idempresa', 'impressao_tardios', 'myzap_migracaoOfertaAt',
    'printer', 'token_computador']);

  await limparMyZap(path.join(TMP, 'config-do-app')); // de novo: nada a fazer, sem erro
});

test('limparMyZap: nunca apaga a pasta protegida nem o que está acima dela', { skip: process.platform === 'darwin' }, async () => {
  criar('jv-printer', 'myzap', 'dados', 'config.json');
  await limparMyZap(path.join(TMP, 'jv-printer', 'myzap', 'dados'));
  assert.equal(existe('jv-printer', 'myzap', 'dados', 'config.json'), true);
});
