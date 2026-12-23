// core/impressora/sensorPapel.js
// v5.1 — pergunta à impressora se tem papel. O Windows só sabe que o trabalho saiu da fila: na ELGIN i9 da
// Capucho (USB como COM virtual) ele sai com ou sem papel, e o pedido #94897 (22/12/2026) foi dado como
// impresso sem sair. Aqui quem responde é a impressora, pelo caminho que ela tiver (serial, USB ou rede) e na
// língua da marca. A que não responde fica como sempre foi: `papel: null`, e ninguém decide nada por ela.
// Códigos de status das marcas: ACBrPosPrinter, função LerStatus (Projeto ACBr, LGPL 2.1).
const net = require('net');
const os = require('os');
const Store = require('electron-store');
const { info } = require('../utils/printerLogger');
const { runPowerShell, psTexto } = require('../utils/powershell');

const store = new Store();
const CHAVE = 'sensor_papel'; // { [impressora]: { canal, lingua, provado, em } }
const ESPERA_MS = 800; // cada resposta; a impressora responde em milissegundos
const bit = (b, n) => Boolean(b & (1 << n));

/**
 * O que perguntar e o que a resposta quer dizer: 'ok' | 'pouco' | 'sem' | 'tampa' | null (não é resposta dela).
 * `certa`: a resposta tem assinatura própria (não dá para confundir com lixo); as outras só valem depois do teste
 * sem papel na tela Papel (`provado`).
 */
const LINGUAS = {
  // Epson e compatíveis (Elgin, Tanca, HPRT, POS-58/80…): DLE EOT 4 = papel, DLE EOT 2 = por que parou
  escpos: {
    nome: 'ESC/POS',
    certa: true,
    perguntas: [{ envia: [0x10, 0x04, 0x04], volta: 1 }, { envia: [0x10, 0x04, 0x02], volta: 1 }],
    le([papel, parada]) {
      const vale = (r) => Boolean(r?.length) && (r[0] & 0x93) === 0x12; // bits fixos do comando
      if (!vale(papel)) return null;
      if (papel[0] & 0x60 || (vale(parada) && bit(parada[0], 5))) return 'sem';
      if (vale(parada) && bit(parada[0], 2)) return 'tampa';
      return papel[0] & 0x0c ? 'pouco' : 'ok';
    },
  },
  bematech: {
    nome: 'Bematech',
    perguntas: [{ envia: [0x1d, 0xf8, 0x31], volta: 5 }],
    le([r]) {
      if (!r || r.length < 2) return null;
      if (bit(r[1], 2) || bit(r[1], 5)) return 'sem';
      if (!bit(r[1], 7)) return 'tampa';
      return bit(r[1], 1) ? 'pouco' : 'ok';
    },
  },
  daruma: {
    nome: 'Daruma',
    perguntas: [{ envia: [0x05], volta: 1 }, { envia: [0x1d, 0x05], volta: 1 }],
    le([a, b]) {
      if (!a?.length) return null;
      if (bit(a[0], 5) || (b?.length && bit(b[0], 1))) return 'sem';
      if (bit(a[0], 7)) return 'tampa';
      return b?.length && bit(b[0], 0) ? 'pouco' : 'ok';
    },
  },
  elgin: {
    nome: 'Elgin',
    perguntas: [{ envia: [0x05], volta: 1 }],
    le([r]) {
      if (!r?.length) return null;
      if (bit(r[0], 1)) return 'sem';
      if (!bit(r[0], 3)) return 'tampa';
      return bit(r[0], 4) ? 'pouco' : 'ok';
    },
  },
};

/** ESC/POS primeiro (não imprime nada em quem não conhece); a da marca só em impressora da marca. */
function linguasDe(impressora) {
  const nome = String(impressora);
  if (/daruma/i.test(nome)) return ['escpos', 'daruma'];
  if (/bematech|mp-?\d{4}/i.test(nome)) return ['escpos', 'bematech'];
  if (/elgin/i.test(nome)) return ['escpos', 'elgin'];
  return ['escpos'];
}

/** Por onde falar com ela, a partir da porta do Windows. null = sem caminho direto (compartilhada, LPT, arquivo…). */
function canalDe({ porta, host, numero } = {}) {
  const p = String(porta || '').trim();
  const com = /^COM(\d+):?$/i.exec(p); // "Bematech_COM3:" fica de fora: a porta é do programa da marca
  if (com) return { tipo: 'serial', porta: `COM${com[1]}` };
  if (/^USB\d{3}$/i.test(p)) return { tipo: 'usb', porta: p.toUpperCase() };
  if (host) return { tipo: 'rede', host: String(host), porta: Number(numero) || 9100 };
  return null;
}

// ── Perguntar ──────────────────────────────────────────────────────
// O PowerShell devolve texto: voltas separadas por ";", respostas por "|", bytes em hexa por "-".
// "12|12;72|32" = duas voltas de duas perguntas. Resposta vazia = não respondeu.
const lerSaida = (texto) => String(texto || '').trim().split(';').filter((v) => v !== '')
  .map((volta) => volta.split('|').map((r) => (r ? r.split('-').map((h) => parseInt(h, 16)) : [])));

const psBytes = (lista) => `[byte[]]@(${lista.join(',')})`;
const psPerguntas = (perguntas) => `@(${perguntas.map((q) => `@{e=${psBytes(q.envia)};n=${q.volta}}`).join(',')})`;
const psVoltas = (perguntas, vezes, intervaloMs, pergunta) => `$voltas = @(); for ($v = 0; $v -lt ${vezes}; $v++) { `
  + `if ($v) { Start-Sleep -Milliseconds ${intervaloMs} }; $rs = @(); `
  + `foreach ($q in ${psPerguntas(perguntas)}) { $r = @(); ${pergunta}; $rs += (($r | ForEach-Object { '{0:x2}' -f $_ }) -join '-') }; `
  + "$voltas += ($rs -join '|') }; $voltas -join ';'";

function scriptSerial(porta, perguntas, vezes, intervaloMs) {
  return `$s = New-Object IO.Ports.SerialPort ${psTexto(porta)}, 9600, 'None', 8, 'One'; `
    + `$s.ReadTimeout = ${ESPERA_MS}; $s.WriteTimeout = ${ESPERA_MS}; $s.DtrEnable = $true; $s.RtsEnable = $true; $s.Open(); try { `
    + psVoltas(perguntas, vezes, intervaloMs, '$s.DiscardInBuffer(); try { $s.Write($q.e, 0, $q.e.Length); '
      + 'for ($i = 0; $i -lt $q.n; $i++) { $r += $s.ReadByte() } } catch { }')
    + ' } finally { $s.Close() }';
}

// O caminho do dispositivo (\\?\USB#VID…) de cada porta USBnnn está no registro. Impressora trocada de entrada deixa
// o caminho antigo lá: usa o primeiro que abrir.
function scriptUsb(porta, perguntas, vezes, intervaloMs) {
  return "Add-Type -Name K -Namespace JV -MemberDefinition '[DllImport(\"kernel32.dll\", SetLastError=true, CharSet=CharSet.Unicode)] "
    + "public static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string n, uint a, uint s, IntPtr p, uint d, uint f, IntPtr t);'; "
    + "$base = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\DeviceClasses\\{28d78fad-5a12-11d1-ae5b-0000f803a8c2}'; $h = $null; "
    + 'foreach ($k in @(Get-ChildItem -LiteralPath $base)) { '
    + "$d = Get-ItemProperty -LiteralPath ($k.PSPath + '\\#\\Device Parameters') -ErrorAction SilentlyContinue; "
    + `if ($d -and ('{0}{1:000}' -f $d.'Base Name', $d.'Port Number') -eq ${psTexto(porta)}) { `
    + "$t = [JV.K]::CreateFile('\\\\?\\' + $k.PSChildName.Substring(4), 3221225472, 3, [IntPtr]::Zero, 3, 1073741824, [IntPtr]::Zero); "
    + 'if (-not $t.IsInvalid) { $h = $t; break } } }; '
    + "if (-not $h) { throw 'porta USB nao abriu' }; $s = New-Object IO.FileStream($h, [IO.FileAccess]::ReadWrite, 1, $true); $mudo = $false; try { "
    // leitura que não voltou fica pendente e comeria a próxima resposta: não respondeu uma vez, não pergunta mais
    + psVoltas(perguntas, vezes, intervaloMs, `if (-not $mudo) { try { if (-not $s.WriteAsync($q.e, 0, $q.e.Length).Wait(${ESPERA_MS})) { throw 'parada' }; `
      + `$b = New-Object byte[] 64; $l = $s.ReadAsync($b, 0, 64); if ($l.Wait(${ESPERA_MS}) -and $l.Result) { $r = @($b[0..([Math]::Min($l.Result, $q.n) - 1)]) } else { $mudo = $true } } catch { $mudo = $true } }`)
    + ' } finally { $h.Close() }';
}

/** Impressora de rede: a mesma conversa num socket, sem PowerShell. Rejeita se não conectar. */
function perguntarRede({ host, porta }, perguntas, vezes, intervaloMs) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port: porta });
    let chegou = [];
    let avisar = () => {};
    s.setTimeout(3000, () => s.destroy(new Error('sem conexão com a impressora')));
    s.on('error', reject);
    s.on('data', (d) => { chegou.push(...d); avisar(); });
    s.on('connect', async () => {
      const voltas = [];
      for (let v = 0; v < vezes; v += 1) {
        if (v) await new Promise((r) => setTimeout(r, intervaloMs));
        const respostas = [];
        for (const q of perguntas) {
          chegou = [];
          s.write(Buffer.from(q.envia));
          await new Promise((r) => {
            const limite = setTimeout(r, ESPERA_MS);
            avisar = () => { if (chegou.length >= q.volta) { clearTimeout(limite); r(); } };
          });
          respostas.push(chegou.slice(0, q.volta));
        }
        voltas.push(respostas);
      }
      s.end();
      resolve(voltas);
    });
  });
}

async function perguntar(canal, lingua, { vezes = 1, intervaloMs = 500, runPs = runPowerShell } = {}) {
  const { perguntas, le } = LINGUAS[lingua];
  let voltas;
  if (canal.tipo === 'rede') voltas = await perguntarRede(canal, perguntas, vezes, intervaloMs);
  else {
    const script = (canal.tipo === 'serial' ? scriptSerial : scriptUsb)(canal.porta, perguntas, vezes, intervaloMs);
    voltas = lerSaida(await runPs(script, 6000 + vezes * (intervaloMs + perguntas.length * ESPERA_MS)));
  }
  return voltas.map(le);
}

// ── Uma conversa por vez ───────────────────────────────────────────
// A porta serial só abre para um: ler enquanto o Windows imprime derrubaria o cupom. A impressão e a leitura
// passam por esta fila. `pegar` devolve a função que solta a vez (pode chamar mais de uma vez).
let vez = Promise.resolve();
async function pegar() {
  const antes = vez;
  let soltar;
  vez = new Promise((r) => { soltar = r; });
  await antes;
  return soltar;
}
async function exclusivo(fn) {
  const soltar = await pegar();
  try { return await fn(); } finally { soltar(); }
}

// ── O que já se sabe de cada impressora ────────────────────────────
const sabidas = () => store.get(CHAVE) || {};
const saber = (impressora) => sabidas()[impressora] || null;
const guardar = (impressora, dado) => store.set(CHAVE, { ...sabidas(), [impressora]: { ...dado, em: new Date().toISOString() } });

const scriptPorta = (impressora) => `$p = Get-CimInstance Win32_Printer | Where-Object { $_.Name -eq ${psTexto(impressora)} } | Select-Object -First 1; `
  + '$t = $null; if ($p) { $t = Get-PrinterPort -Name $p.PortName -ErrorAction SilentlyContinue }; '
  + '@{ porta = $p.PortName; host = $t.PrinterHostAddress; numero = $t.PortNumber } | ConvertTo-Json -Compress';

/** Descobre o caminho e a língua (na abertura, na troca de impressora e no teste da tela). Nunca lança. */
async function descobrir(impressora, { runPs = runPowerShell, windows = os.platform() === 'win32' } = {}) {
  const antes = saber(impressora);
  let canal = null;
  let papel = null;
  let lingua = null;
  let motivo = null;
  try {
    if (!windows && runPs === runPowerShell) throw new Error('só no Windows');
    canal = canalDe(JSON.parse(String(await runPs(scriptPorta(impressora), 15000)).replace(/^\uFEFF/, '').trim() || '{}'));
    if (!canal) throw new Error('ligada de um jeito que não deixa perguntar (compartilhada ou programa da marca)');
    for (const l of linguasDe(impressora)) {
      try { [papel] = await exclusivo(() => perguntar(canal, l, { runPs })); } catch (e) { motivo = e?.message || String(e); }
      if (papel) { lingua = l; motivo = null; break; }
    }
  } catch (e) { motivo = e?.message || String(e); }
  // desligada na abertura (ou PowerShell frio): não esquece o que já sabia dela
  if (!lingua && antes?.lingua && (!canal || JSON.stringify(canal) === JSON.stringify(antes.canal))) {
    info('Sensor de papel: não respondeu agora; vale o que já se sabia', { metadata: { impressora, motivo } });
    return { papel: null, canal: antes.canal, lingua: antes.lingua, motivo };
  }
  const mesma = antes?.lingua === lingua && antes?.canal?.tipo === canal?.tipo;
  guardar(impressora, { canal, lingua, provado: Boolean(lingua && mesma && antes?.provado), reprovado: Boolean(lingua && mesma && antes?.reprovado) });
  info('Sensor de papel: resposta da impressora', { metadata: { impressora, canal, lingua, papel, motivo } });
  return { papel, canal, lingua, motivo };
}

/** Só decide (segurar, reimprimir) quem tem resposta com assinatura própria ou já provou no teste sem papel. */
const confiavel = (impressora) => {
  const s = saber(impressora);
  return Boolean(s?.lingua && !s.reprovado && (LINGUAS[s.lingua].certa || s.provado));
};

/** Teste sem papel da tela: `passou` = ela acusou a falta. Reprovada, a resposta dela não decide mais nada. */
function provar(impressora, passou) {
  const s = saber(impressora);
  if (s?.lingua) guardar(impressora, { ...s, provado: passou, reprovado: !passou });
}

/**
 * Tem papel? `vezes` > 1 = continua perguntando enquanto ela termina de imprimir o que está na memória: vale a pior
 * resposta. null = não respondeu (desligada, porta ocupada, não sabe): quem chama segue como se não houvesse sensor.
 */
async function ler(impressora, { vezes = 1, runPs } = {}) {
  const s = saber(impressora);
  if (!s?.lingua || !s.canal) return null;
  try {
    const leituras = (await exclusivo(() => perguntar(s.canal, s.lingua, { vezes, runPs }))).filter(Boolean);
    return ['sem', 'tampa', 'pouco', 'ok'].find((p) => leituras.includes(p)) || null;
  } catch (_e) {
    return null;
  }
}

module.exports = { descobrir, ler, confiavel, provar, saber, pegar, LINGUAS, linguasDe, canalDe, lerSaida, perguntar, scriptSerial, scriptUsb };
