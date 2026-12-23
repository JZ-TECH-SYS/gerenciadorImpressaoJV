// core/utils/powershell.js — uma chamada curta ao PowerShell (saiu do confirmacao.js na v5.1).
const os = require('os');
const { execFile } = require('child_process');

const isWindows = os.platform() === 'win32';

// ── PowerShell (mesmo estilo do listarImpressoras) ─────────────────
// execFile sem shell: nada de aspas do cmd. Timeout mata o processo e a janela
// fica oculta (sem pisca-pisca de console a cada consulta).
const PS_PREFIXO = "$ProgressPreference = 'SilentlyContinue'; "
  + 'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}; '
  + "$ErrorActionPreference = 'Stop'; ";

function runPowerShell(script, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    if (!isWindows) {
      reject(new Error('PowerShell indisponível fora do Windows'));
      return;
    }
    // Relógio próprio: com o driver travado o "matar" do execFile não termina, e quem espera a vez da impressora
    // (imprimir e perguntar do papel dividem a mesma fila) pararia a loja calado.
    const limite = setTimeout(() => reject(new Error('PowerShell preso: não terminou nem depois de mandar parar')), timeoutMs + 3000);
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', PS_PREFIXO + script],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout) => { clearTimeout(limite); if (err) reject(err); else resolve(String(stdout)); }
    );
  });
}

// Texto entre aspas simples do PowerShell (aspas simples, inclusive as
// tipográficas, viram duplas).
const psTexto = (s) => `'${String(s).replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;

module.exports = { runPowerShell, psTexto };
