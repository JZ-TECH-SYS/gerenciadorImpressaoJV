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
const CHAVE = 'sensor_papel'; // { [impressora]: { canal, lingua, viuPapel, viuFalta, calada, desligado, em } }
const ESPERA_MS = 800; // cada resposta; a impressora responde em milissegundos
const LARGURA_CUPOM_MM = 120; // papel padrão do driver: 58, 73, 80… é de cupom; A4 tem 210
const bit = (b, n) => Boolean(b & (1 << n));

/**
 * O que perguntar e o que a resposta quer dizer: 'ok' | 'pouco' | 'sem' | 'tampa' | null (não é resposta dela).
 */
const LINGUAS = {
  // Epson e compatíveis (Elgin, Tanca, HPRT, POS-58/80…): DLE EOT 4 = papel, DLE EOT 2 = por que parou
  escpos: {
    nome: 'ESC/POS',
    envia: [0x10, 0x04, 0x04, 0x10, 0x04, 0x02],
    volta: 2,
    le([papel, parada]) {
      const vale = (b) => (b & 0x93) === 0x12; // bits fixos do comando
      if (!vale(papel)) return null;
      const p = vale(parada) ? parada : 0;
      if ((papel & 0x60) === 0x60 || bit(p, 5)) return 'sem';
      if ((p & 0x0c) === 0x04) return 'tampa'; // 0x0c aqui é "pouco papel" de uma resposta que chegou trocada
      return papel & 0x0c ? 'pouco' : 'ok';
    },
  },
  bematech: {
    nome: 'Bematech',
    envia: [0x1d, 0xf8, 0x31],
    volta: 5,
    le([, b]) {
      if (b === undefined) return null;
      if (bit(b, 2) || bit(b, 5)) return 'sem';
      if (!bit(b, 7)) return 'tampa';
      return bit(b, 1) ? 'pouco' : 'ok';
    },
  },
  daruma: {
    nome: 'Daruma',
    envia: [0x05, 0x1d, 0x05], // ENQ e GS ENQ
    volta: 2,
    le([a, b]) {
      if (a === undefined) return null;
      if (bit(a, 5) || bit(b, 1)) return 'sem';
      if (bit(a, 7) || (b !== undefined && !bit(b, 4))) return 'tampa';
      return bit(b, 0) ? 'pouco' : 'ok';
    },
  },
  elgin: {
    nome: 'Elgin',
    envia: [0x05],
    volta: 1,
    le([a]) {
      if (a === undefined || a === 0x11 || a === 0x13) return null; // XON/XOFF: é a serial controlando o fluxo
      if (bit(a, 1)) return 'sem';
      if (!bit(a, 3)) return 'tampa';
      return bit(a, 4) ? 'pouco' : 'ok';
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
// Cada volta manda a pergunta e junta as respostas até completar ou estourar o tempo. O PowerShell devolve texto:
// voltas separadas por ";", bytes em hexa por "-" ("12-12;72-32"). Volta sem resposta não aparece.
const lerSaida = (texto) => String(texto || '').trim().split(';').filter(Boolean)
  .map((volta) => volta.split('-').map((h) => parseInt(h, 16)));

const psVoltas = ({ envia, volta }, vezes, intervaloMs, pergunta) => `$q = [byte[]]@(${envia.join(',')}); $n = ${volta}; $voltas = @(); `
  + `for ($v = 0; $v -lt ${vezes}; $v++) { if ($v) { Start-Sleep -Milliseconds ${intervaloMs} }; $r = @(); ${pergunta}; `
  + "$voltas += (($r | ForEach-Object { '{0:x2}' -f $_ }) -join '-') }; $voltas -join ';'";

const PS_KERNEL = "Add-Type -Name K -Namespace JV -MemberDefinition '[DllImport(\"kernel32.dll\", SetLastError=true, CharSet=CharSet.Unicode)] "
  + 'public static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string n, uint a, uint s, IntPtr p, uint d, uint f, IntPtr t); '
  + "[DllImport(\"kernel32.dll\")] public static extern bool EscapeCommFunction(Microsoft.Win32.SafeHandles.SafeFileHandle h, uint f);'; ";

// A conversa por um dispositivo já aberto em $h. $cheia = ela não aceitou nem a pergunta (parou com a memória cheia). A
// leitura que não voltou ($l) fica valendo para a volta seguinte: a resposta atrasada é tão boa quanto a nova.
const psDispositivo = (lingua, vezes, intervaloMs, bloco) => '$s = New-Object IO.FileStream($h, [IO.FileAccess]::ReadWrite, 1, $true); $l = $null; $cheia = $false; try { '
  + psVoltas(lingua, vezes, intervaloMs, `try { if (-not $cheia) { $cheia = -not $s.WriteAsync($q, 0, $q.Length).Wait(${ESPERA_MS}) }; `
    + `$fim = [DateTime]::UtcNow.AddMilliseconds(${ESPERA_MS}); while ($r.Count -lt $n -and -not $cheia) { `
    + '$ms = [int]($fim - [DateTime]::UtcNow).TotalMilliseconds; if ($ms -le 0) { break }; '
    + `if (-not $l) { $b = New-Object byte[] ${bloco}; $l = $s.ReadAsync($b, 0, ${bloco}) }; if (-not $l.Wait($ms)) { break }; `
    + 'if ($l.Result) { $r += $b[0..($l.Result - 1)] } else { Start-Sleep -Milliseconds 30 }; $l = $null } } catch { $l = $null }')
  + ' } finally { $h.Close() }';

function scriptSerial(porta, lingua, vezes, intervaloMs) {
  // a mesma velocidade com que o Windows imprime nela ("115200,n,8,1"): em outra, a impressora leria a pergunta como
  // lixo e poderia imprimi-lo. Em USB que vira COM tanto faz.
  return "$c = @([string](Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Ports' -ErrorAction SilentlyContinue)."
    + `${psTexto(`${porta}:`)} -split ','); $s = New-Object IO.Ports.SerialPort ${psTexto(porta)}, `
    + "$(if ($c[0] -match '^\\d+$') { [int]$c[0] } else { 9600 }), $(switch ($c[1]) { 'e' { 'Even' } 'o' { 'Odd' } default { 'None' } }), "
    + "$(if ($c[2] -eq '7') { 7 } else { 8 }), $(if ($c[3] -eq '2') { 'Two' } else { 'One' }); "
    + `$s.ReadTimeout = ${ESPERA_MS}; $s.WriteTimeout = ${ESPERA_MS}; $s.DtrEnable = $true; $s.RtsEnable = $true; `
    // "acesso negado" = o Windows ainda está fechando a porta do cupom que acabou de sair
    + 'for ($t = 0; ; $t++) { try { $s.Open(); break } catch [UnauthorizedAccessException] { if ($t -ge 6) { throw }; Start-Sleep -Milliseconds 300 } '
    + 'catch { $s = $null; break } }; '
    + `if ($s) { try { ${psVoltas(lingua, vezes, intervaloMs, 'try { $s.DiscardInBuffer(); $s.Write($q, 0, $q.Length); while ($r.Count -lt $n) { $r += $s.ReadByte() } } catch { }')} } finally { $s.Close() } } `
    // v5.1.1: a COM virtual da ELGIN i9 (Capucho, 23/12/2026) abre, mas o .NET a recusa (ArgumentException) porque o
    // driver não responde às perguntas de porta serial. Abre direto. Um byte por leitura: em COM a leitura só volta cheia.
    + `else { ${PS_KERNEL}for ($t = 0; $t -lt 3; $t++) { if ($t) { Start-Sleep -Milliseconds 300 }; `
    + `$h = [JV.K]::CreateFile(${psTexto(`\\\\.\\${porta}`)}, 3221225472, 0, [IntPtr]::Zero, 3, 1073741824, [IntPtr]::Zero); if (-not $h.IsInvalid) { break } }; `
    + "if ($h.IsInvalid) { throw 'porta COM nao abriu' }; [void][JV.K]::EscapeCommFunction($h, 5); [void][JV.K]::EscapeCommFunction($h, 3); " // DTR e RTS
    + `${psDispositivo(lingua, vezes, intervaloMs, 1)} }`;
}

// O caminho do dispositivo (\\?\USB#VID…) de cada porta USBnnn está no registro. Impressora trocada de entrada deixa
// o caminho antigo lá: usa o primeiro que abrir.
function scriptUsb(porta, lingua, vezes, intervaloMs) {
  return PS_KERNEL
    + "$base = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\DeviceClasses\\{28d78fad-5a12-11d1-ae5b-0000f803a8c2}'; $h = $null; "
    + 'foreach ($k in @(Get-ChildItem -LiteralPath $base)) { '
    + "$d = Get-ItemProperty -LiteralPath ($k.PSPath + '\\#\\Device Parameters') -ErrorAction SilentlyContinue; "
    + `if ($d -and ('{0}{1:000}' -f $d.'Base Name', $d.'Port Number') -eq ${psTexto(porta)}) { `
    + "$t = [JV.K]::CreateFile('\\\\?\\' + $k.PSChildName.Substring(4), 3221225472, 3, [IntPtr]::Zero, 3, 1073741824, [IntPtr]::Zero); "
    + 'if (-not $t.IsInvalid) { $h = $t; break } } }; '
    + `if (-not $h) { throw 'porta USB nao abriu' }; ${psDispositivo(lingua, vezes, intervaloMs, 64)}`;
}

/** Impressora de rede: a mesma conversa num socket, sem PowerShell. Rejeita se não conectar. */
function perguntarRede({ host, porta }, { envia, volta }, vezes, intervaloMs) {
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
        chegou = [];
        s.write(Buffer.from(envia));
        await new Promise((r) => {
          const limite = setTimeout(r, ESPERA_MS);
          avisar = () => { if (chegou.length >= volta) { clearTimeout(limite); r(); } };
        });
        voltas.push(chegou);
      }
      s.end();
      resolve(voltas);
    });
  });
}

/** Uma leitura por volta ([] = ficou calada). Rejeita quando nem dá para falar com ela (porta não abre, sem rede). */
async function perguntar(canal, lingua, { vezes = 1, intervaloMs = 800, runPs = runPowerShell } = {}) {
  const l = LINGUAS[lingua];
  let voltas;
  if (canal.tipo === 'rede') voltas = await perguntarRede(canal, l, vezes, intervaloMs);
  else {
    const script = (canal.tipo === 'serial' ? scriptSerial : scriptUsb)(canal.porta, l, vezes, intervaloMs);
    voltas = lerSaida(await runPs(script, 9000 + vezes * (intervaloMs + 2 * ESPERA_MS)));
  }
  return voltas.map((v) => l.le(v.slice(0, l.volta))).filter(Boolean);
}
const pior = (leituras) => ['sem', 'tampa', 'pouco', 'ok'].find((p) => leituras.includes(p)) || null;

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

const temPapel = (papel) => papel === 'ok' || papel === 'pouco';

/** Já a vimos dizer que tem papel? (a que vive dizendo "sem papel" nunca decide nada) */
function aprender(impressora, papel) {
  const s = saber(impressora);
  if (s?.lingua && !s.viuPapel && temPapel(papel)) guardar(impressora, { ...s, viuPapel: true });
}

const scriptPorta = (impressora) => `$n = ${psTexto(impressora)}; $p = Get-CimInstance Win32_Printer | Where-Object { $_.Name -eq $n } | Select-Object -First 1; `
  + '$t = $null; if ($p) { $t = Get-PrinterPort -Name $p.PortName -ErrorAction SilentlyContinue }; '
  + '$mm = 0; try { Add-Type -AssemblyName System.Drawing; $g = New-Object Drawing.Printing.PrinterSettings; $g.PrinterName = $n; '
  + '$mm = [int]($g.DefaultPageSettings.PaperSize.Width * 0.254) } catch { }; '
  + '@{ porta = $p.PortName; host = $t.PrinterHostAddress; numero = $t.PortNumber; largura = $mm } | ConvertTo-Json -Compress';

const resumo = (e) => String(e?.message || e).split('\n').slice(-4).join(' ').trim().slice(-300);

/**
 * Descobre o caminho e a língua (na abertura, na troca de impressora e no teste da tela). Nunca lança.
 * A pergunta vai crua para a impressora: numa de escritório poderia virar uma folha com lixo. Por isso, sozinho, só
 * pergunta para impressora de cupom; `forcar` é o teste da tela, com a pessoa na frente dela.
 */
async function descobrir(impressora, { forcar = false, runPs = runPowerShell, windows = os.platform() === 'win32' } = {}) {
  const antes = saber(impressora);
  let canal = null;
  let papel = null;
  let lingua = null;
  let motivo = null; // em português: aparece na tela
  let erro = null; // o que o PowerShell disse, para o log
  try {
    if (!windows && runPs === runPowerShell) throw new Error('só no Windows');
    // Computador frio leva mais de 15 s só para abrir o PowerShell (Tempero, 23/12/2026). Quem já respondeu um dia fica
    // no limite curto: pode haver um cupom esperando esta resposta (insistir, no guardaPapel).
    const dados = JSON.parse(String(await runPs(scriptPorta(impressora), antes?.lingua ? 15000 : 60000)).replace(/^\uFEFF/, '').trim() || '{}');
    canal = canalDe(dados);
    if (!canal) throw new Error('ligada de um jeito que não deixa perguntar (compartilhada ou programa da marca)');
    const deCupom = Number(store.get('printer_paper_mm')) > 0 || (dados.largura > 0 && dados.largura <= LARGURA_CUPOM_MM);
    if (!forcar && !deCupom && !antes?.lingua) throw new Error('não parece impressora de cupom: só pergunta pelo teste da tela Papel');
    // a que já se conhece só ouve a língua dela: o lixo de quem está ligando não pode virar outra língua
    const conhecida = !forcar && antes?.viuPapel && JSON.stringify(canal) === JSON.stringify(antes.canal);
    for (const l of conhecida ? [antes.lingua] : linguasDe(impressora)) {
      try { papel = pior(await exclusivo(() => perguntar(canal, l, { runPs }))); } catch (e) {
        motivo = `não deu para falar com ela por ${canal.host || canal.porta} (desligada ou com o cabo solto?)`;
        erro = resumo(e);
      }
      if (papel) { lingua = l; motivo = null; erro = null; break; }
    }
  } catch (e) {
    const doWindows = /^Command failed/.test(e?.message); // aqui a mensagem é o comando inteiro: serve ao log, não à tela
    motivo = doWindows ? 'o Windows não respondeu; espere um minuto e tente de novo' : e?.message || String(e);
    if (doWindows) erro = resumo(e);
  }
  const mesma = antes?.lingua && (!canal || JSON.stringify(canal) === JSON.stringify(antes.canal));
  if (!lingua && mesma) { // desligada na abertura (ou PowerShell frio): não esquece o que já sabia dela
    info('Sensor de papel: não respondeu agora; vale o que já se sabia', { metadata: { impressora, motivo, erro } });
    return { papel: null, canal, lingua: antes.lingua, motivo }; // canal null = nem o Windows respondeu
  }
  guardar(impressora, { ...(mesma && antes.lingua === lingua ? antes : {}), canal, lingua });
  aprender(impressora, papel);
  info('Sensor de papel: resposta da impressora', { metadata: { impressora, canal, lingua, papel, motivo, erro } });
  return { papel, canal, lingua, motivo };
}

/**
 * 'provado' (passou no teste sem papel da tela Papel) | 'responde' (falta o teste) | 'desligado' | 'nao_responde'.
 * Só a provada decide alguma coisa: nas outras a loja imprime como na 5.0 (João, 23/12/2026).
 */
function situacao(impressora) {
  const s = saber(impressora);
  if (!s?.lingua) return 'nao_responde';
  if (s.desligado) return 'desligado';
  return s.viuPapel && s.viuFalta ? 'provado' : 'responde';
}
const confiavel = (impressora) => situacao(impressora) === 'provado';

/** A loja liga e desliga o sensor na tela Papel. */
function usar(impressora, sim) {
  const s = saber(impressora);
  if (s) guardar(impressora, { ...s, desligado: !sim });
}

/**
 * Teste sem papel da tela: aprende como ela conta a falta. 'sem' | 'tampa' = acusa; 'calada' = para de responder (e
 * passa a valer como falta); 'ok' | 'pouco' = não percebe, e deixa de decidir; null = nem deu para falar com ela.
 */
async function provarSemPapel(impressora, { runPs } = {}) {
  const s = saber(impressora);
  if (!s?.lingua || !s.viuPapel) return null;
  let leituras;
  try { leituras = await exclusivo(() => perguntar(s.canal, s.lingua, { vezes: 2, runPs })); } catch (_e) { return null; }
  const papel = pior(leituras) || 'calada';
  const percebeu = !temPapel(papel);
  guardar(impressora, { ...s, viuFalta: percebeu, calada: papel === 'calada', desligado: !percebeu });
  return papel;
}

/**
 * Tem papel? `vezes` > 1 = continua perguntando enquanto ela termina de imprimir o que está na memória: vale a pior
 * resposta. `confirma` = a falta dita uma vez só pode ser ruído: pergunta de novo antes de acreditar.
 * null = não respondeu (desligada, porta ocupada, não sabe).
 */
async function ler(impressora, { vezes = 1, confirma = false, runPs } = {}) {
  const s = saber(impressora);
  if (!s?.lingua || !s.canal) return null;
  const olhar = (n) => exclusivo(() => perguntar(s.canal, s.lingua, { vezes: n, runPs }));
  let leituras;
  try {
    // a que fica calada sem papel também cala enquanto imprime: insiste antes de concluir
    leituras = await olhar(s.calada ? Math.max(vezes, 4) : vezes);
  } catch (_e) { return null; }
  if (confirma && leituras.filter((p) => !temPapel(p)).length === 1) {
    const denovo = await olhar(1).catch(() => []);
    if (denovo.some(temPapel)) leituras = denovo;
  }
  const papel = pior(leituras);
  aprender(impressora, papel);
  return papel || (s.calada ? 'sem' : null);
}

module.exports = {
  descobrir, ler, confiavel, situacao, usar, provarSemPapel, saber, pegar, LINGUAS, linguasDe, canalDe, lerSaida, perguntar, scriptSerial, scriptUsb,
};
