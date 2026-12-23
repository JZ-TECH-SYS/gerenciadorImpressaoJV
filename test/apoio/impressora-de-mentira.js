// Ambiente dos testes do papel: electron e electron-store de mentira, e uma impressora ESC/POS num socket de verdade.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-papel-test-'));
for (const v of ['TMPDIR', 'TMP', 'TEMP']) process.env[v] = TMP;
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
Object.defineProperty(process, 'platform', { value: 'win32' }); // o laço só confirma o cupom no Windows

const IMP = 'ELGIN i9(USB)';
const dados = { apiToken: 'tok', apiUrl: 'https://api.test/', idempresa: '3', printer: IMP, printer_paper_mm: 80 };
const stub = (nome, exports) => { const f = require.resolve(nome); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
stub('electron', {});
stub('electron-store', class {
  get(k) { return dados[k] === undefined ? undefined : JSON.parse(JSON.stringify(dados[k])); }

  set(k, v) { dados[k] = v; }
});
const impressos = [];
const hooks = { durante: null }; // o que acontece enquanto o cupom imprime
stub('../../core/impressora/imprimirHtml', async (o) => { impressos.push(o); await hooks.durante?.(o); return { success: true, jobId: 'x', source: 'teste' }; });

const papel = { estado: 'ok', muda: false, atraso: 0, perguntas: 0, roteiro: [] }; // roteiro: a resposta de cada pergunta, na ordem ('cala' = nenhuma); acabou, vale o estado
const RESPOSTA = { ok: [0x12, 0x12], pouco: [0x1e, 0x12], sem: [0x72, 0x32], tampa: [0x12, 0x16] };
const servidor = net.createServer((s) => {
  s.on('error', () => {});
  s.on('data', (d) => {
    papel.perguntas += 1;
    const estado = papel.roteiro.shift() || papel.estado;
    if (papel.muda || estado === 'cala') return;
    const volta = [];
    for (let i = 0; i + 2 < d.length; i += 1) if (d[i] === 0x10 && d[i + 1] === 0x04) volta.push(RESPOSTA[estado][d[i + 2] === 4 ? 0 : 1]);
    if (volta.length) setTimeout(() => s.write(Buffer.from(volta)), papel.atraso);
  });
});
const canal = { tipo: 'rede', host: '127.0.0.1', porta: 0 };
const abrir = () => new Promise((r) => { servidor.listen(0, '127.0.0.1', () => { canal.porta = servidor.address().port; r(); }); });
const conhecida = (mais = {}) => { dados.sensor_papel = { [IMP]: { canal, lingua: 'escpos', viuPapel: true, viuFalta: true, em: new Date().toISOString(), ...mais } }; };
const zerar = () => {
  Object.assign(papel, { estado: 'ok', muda: false, atraso: 0, perguntas: 0, roteiro: [] }); impressos.length = 0; hooks.durante = null;
  conhecida(); Object.assign(dados, { printer: IMP, cupons_sem_papel: [], impressao_tardios: [], impressao_pausadaPeloUsuario: false });
};
const dorme = (ms) => new Promise((r) => { setTimeout(r, ms); });
// folgado: no WSL cada rastreio abre o PowerShell de verdade, e com a máquina cheia isso leva segundos
const espera = async (cond, ms = 40000) => { const ate = Date.now() + ms; while (!cond()) { if (Date.now() > ate) throw new Error(`não aconteceu em ${ms} ms: ${cond}`); await dorme(40); } };

module.exports = { IMP, dados, impressos, hooks, papel, servidor, canal, abrir, conhecida, zerar, dorme, espera };
