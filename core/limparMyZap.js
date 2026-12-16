// core/limparMyZap.js
// v5.0 — o gerenciador deixou de ser também o MyZap. A 4.x baixava o motor (e guardava ao lado a sessão do
// WhatsApp e o .env dele) em <dados locais>/jv-printer/myzap*: na abertura, só essas pastas somem, e depois as
// chaves de config que eram só dele. O config.json (electron-store, em %APPDATA%) nunca. Roda a cada abertura:
// o que um arquivo preso deixou para trás sai na próxima.
const fs = require('fs');
const os = require('os');
const path = require('path');
const Store = require('electron-store');
const { info, warn } = require('./utils/logger');

const NOMES = ['myzap', 'myzap-data', 'myzap-packs', 'myzap.old', 'myzap.staging', 'myzap.broken',
  'myzap.rescue-data', 'myzap.code-backup'];
const FICA = new Set(['myzap_migracaoOfertaAt']); // é do instalador (migracaoInstalador), não do MyZap

/** Onde a 4.x punha o motor (autoConfig.getDefaultMyZapDirectory, sem o "myzap" do fim). */
function baseDoMotor(plataforma = process.platform, env = process.env, home = os.homedir()) {
  if (plataforma === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'jv-printer');
  if (plataforma === 'darwin') return path.join(home, 'Library', 'Application Support', 'jv-printer');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'jv-printer');
}

/** As pastas do motor: as do lugar padrão e, se o diretório salvo era outro "myzap", as de lá. */
function pastasDoMotor(diretorioSalvo, base = baseDoMotor()) {
  const bases = [base];
  const salvo = String(diretorioSalvo || '').trim();
  if (salvo && path.isAbsolute(salvo) && path.basename(salvo).toLowerCase() === 'myzap') bases.push(path.dirname(salvo));
  return [...new Set(bases.flatMap((b) => NOMES.map((n) => path.join(b, n))))];
}

/** @param {string} protegida pasta que nunca sai, nem nada acima dela (a da config: app.getPath('userData')) */
async function limparMyZap(protegida) {
  const store = new Store();
  const alvo = String(protegida || '').toLowerCase();
  let sobrou = false;
  for (const pasta of pastasDoMotor(store.get('myzap_diretorio'))) {
    if (alvo && alvo.startsWith(pasta.toLowerCase())) continue;
    if (!fs.existsSync(pasta)) continue;
    try {
      // assíncrono: o motor tem milhares de arquivos e o processo principal é o que imprime
      await fs.promises.rm(pasta, { recursive: true, force: true, maxRetries: 2 });
      info('Motor do MyZap da 4.x removido', { metadata: { pasta } });
    } catch (e) {
      sobrou = true;
      warn('Pasta do MyZap da 4.x não saiu agora (arquivo em uso?): tenta de novo na próxima abertura', {
        metadata: { pasta, error: e?.message || String(e) }
      });
    }
  }
  if (sobrou) return; // as chaves guardam o diretório salvo para a próxima tentativa
  const chaves = Object.keys(store.store).filter((k) => /^(myzap|clickexpress)_/.test(k) && !FICA.has(k));
  chaves.forEach((k) => store.delete(k));
  if (chaves.length) info('Configurações do MyZap removidas', { metadata: { chaves } });
}

module.exports = { limparMyZap, pastasDoMotor, baseDoMotor };
