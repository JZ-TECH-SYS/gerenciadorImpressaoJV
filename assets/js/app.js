/* Janela única do JV Printer (v5.0: só impressão).
 * Filosofia (herdada do estudo/wuzapi): a tela Início traduz o estado do
 * sistema em UMA frase sem jargão + UM botão de ação. O resto é detalhe
 * organizado por aba. Nada de botão de contorno de bug. */

const $ = (id) => document.getElementById(id);

/* ── estado compartilhado do poll ── */
let overview = null;
let mostrarFormConectar = false; // conectado: o formulário só aparece se pedirem

/* ── navegação por abas ── */
function irParaAba(tab) {
  if (!document.querySelector(`.tab[data-tab="${tab}"]`)) return;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.id === `pane-${tab}`));
  if (tab === 'impressao') carregarImpressoras();
  if (tab === 'config' && overview?.conexao?.precisaConectar) setTimeout(() => $('con-usuario').focus(), 0);
}

document.querySelectorAll('.tab').forEach((b) => {
  b.addEventListener('click', () => irParaAba(b.dataset.tab));
});
window.api.onGotoTab((tab) => irParaAba(tab));

const tabInicial = new URLSearchParams(location.search).get('tab');
if (tabInicial) irParaAba(tabInicial);

/* ── poll ── */
async function pollOverview() {
  try {
    overview = await window.api.getOverview();
  } catch (_e) { /* mantém o último */ }
  renderTudo();
}

/* ── conexão (v5.0: token do computador) ── */
const TEXTO_CONECTAR = {
  token_recusado: {
    nivel: 'problema',
    titulo: 'O sistema recusou este computador',
    explicacao: 'Ele foi desconectado no sistema ou o acesso venceu. Entre com o seu usuário e senha para voltar a imprimir — os pedidos ficam guardados no sistema.'
  },
  registro_recusado: {
    nivel: 'atencao',
    titulo: 'Falta conectar este computador',
    explicacao: 'A impressão continua por enquanto. Entre com o mesmo usuário e a mesma senha do sistema para ela não parar depois.'
  },
  sem_credencial: {
    nivel: 'problema',
    titulo: 'Falta conectar este computador',
    explicacao: 'Entre com o mesmo usuário e a mesma senha que você usa no sistema. Leva 1 minuto e o resto é automático.'
  }
};

function irParaConectar() {
  irParaAba('config');
  $('con-usuario').focus();
}

/* ── SEMÁFORO: estado composto → frase + ação ── */
function avaliar() {
  const o = overview;
  if (!o) return { nivel: 'neutro', titulo: 'Verificando o sistema…', explicacao: 'Aguarde um instante.', acao: null };

  const cx = o.conexao || {};
  if (cx.precisaConectar) {
    const t = TEXTO_CONECTAR[cx.motivo] || TEXTO_CONECTAR.sem_credencial;
    return { ...t, acao: { label: 'Conectar', fn: irParaConectar } };
  }

  const imp = o.printing || {};
  if (!imp.impressora) {
    return {
      nivel: 'problema',
      titulo: 'Falta escolher a impressora',
      explicacao: 'Sem impressora definida, os pedidos não saem no balcão. Escolher leva 10 segundos.',
      acao: { label: 'Escolher impressora', fn: () => irParaAba('impressao') }
    };
  }
  if (imp.configurada && imp.pausadoPeloUsuario) {
    return {
      nivel: 'atencao',
      titulo: 'Impressão pausada por você',
      explicacao: 'Os pedidos estão ficando aguardando no sistema e nada será impresso até retomar.',
      acao: { label: 'Retomar impressão', fn: alternarImpressao }
    };
  }
  const papel = o.papel || {};
  if (papel.segurando) {
    const n = papel.esperando;
    const guardados = n === 1 ? '1 cupom sai sozinho' : `${n} cupons saem sozinhos`;
    const calar = { label: 'Parar o som', fn: () => window.api.silenciarPapel() };
    if (papel.muda) {
      return {
        nivel: 'problema',
        titulo: 'A impressora não está respondendo',
        explicacao: `Confira se ela está ligada, com a bobina no lugar e a tampa fechada. Assim que ela responder, ${n ? `${guardados} e ` : ''}os pedidos novos voltam a imprimir.${papel.conferir ? ' Confira se o último cupom saiu inteiro: ele não se repete.' : ' Nada se perde.'}`,
        acao: calar,
        acao2: { label: 'Está tudo certo com ela, imprimir', fn: imprimirAssimMesmo }
      };
    }
    return {
      nivel: 'problema',
      titulo: `${papel.simulando ? 'Simulação: ' : ''}${papel.papel === 'tampa' ? 'A tampa da impressora está aberta' : 'Acabou o papel da impressora'}`,
      explicacao: `${papel.papel === 'tampa' ? 'Confira a bobina' : 'Troque a bobina'} e feche a tampa: ${n ? `${guardados} e ` : ''}os pedidos novos voltam a imprimir. Nada se perde.`,
      acao: papel.simulando ? { label: 'Pronto, troquei o papel', fn: () => rodarTeste('papel_trocado') } : calar,
      // discreto de propósito: quem clica sem ter papel perde cupom
      acao2: papel.simulando ? calar : { label: 'Tem papel, imprimir assim mesmo', fn: imprimirAssimMesmo }
    };
  }
  if (imp.ultimoErroImpressao && (Date.now() - new Date(imp.ultimoErroImpressao.em).getTime()) < 10 * 60 * 1000) {
    return {
      nivel: 'atencao',
      titulo: 'A última impressão falhou',
      explicacao: (imp.ultimoErroImpressao.erro || 'Erro na impressora') + '. Verifique papel/energia da impressora e faça um teste.',
      acao: { label: 'Testar impressão', fn: () => irParaAba('impressao') }
    };
  }

  if (papel.papel === 'pouco') {
    return {
      nivel: 'atencao',
      titulo: 'O papel está acabando',
      explicacao: 'A impressora avisou que a bobina está no fim. Deixe outra por perto.',
      acao: null
    };
  }

  const hoje = imp.impressoesHoje ?? 0;
  return {
    nivel: 'ok',
    titulo: 'Tudo funcionando',
    explicacao: `Impressão automática ativa. ${hoje > 0 ? `${hoje} pedido(s) impresso(s) hoje.` : 'Aguardando novos pedidos.'}`,
    acao: null
  };
}

/* ── render ── */
function renderTudo() {
  const o = overview;

  // topo
  if (o) $('top-versao').textContent = `v${o.appVersion}${o.isPackaged ? '' : ' · dev'}`;
  const cx = o?.conexao || {};
  let [cls, txt] = ['chip-ok', 'Conectado'];
  if (!o) [cls, txt] = ['chip-neutro', 'Verificando…'];
  else if (cx.motivo === 'registro_recusado') [cls, txt] = ['chip-warn', 'Falta conectar']; // ainda imprime
  else if (cx.precisaConectar) [cls, txt] = ['chip-bad', 'Desconectado'];
  const chip = $('chip-conexao');
  chip.className = `chip ${cls}`;
  chip.textContent = txt;

  // semáforo
  const st = avaliar();
  const sem = $('semaforo');
  sem.className = `semaforo nivel-${st.nivel}`;
  $('sem-titulo').textContent = st.titulo;
  $('sem-explicacao').textContent = st.explicacao;
  for (const [id, acao] of [['sem-acao', st.acao], ['sem-acao2', st.acao2]]) {
    const botao = $(id);
    botao.classList.toggle('d-none', !acao);
    if (acao) { botao.textContent = acao.label; botao.onclick = acao.fn; }
  }

  if (!o) return;
  renderPapel(o.papel || {});

  // card e aba da conexão
  const empresa = cx.idempresa ? `empresa ${cx.idempresa}` : '';
  $('dot-conexao').className = `dot ${cx.precisaConectar ? (cx.motivo === 'registro_recusado' ? 'dot-warn' : 'dot-bad') : 'dot-ok'}`;
  $('card-conexao').textContent = cx.precisaConectar ? 'Falta conectar' : 'Conectado';
  $('card-conexao-sub').textContent = cx.precisaConectar
    ? 'entre com usuário e senha em Configurações'
    : `${empresa}${cx.tipo === 'computador' ? ' · token deste computador' : ' · trocando o acesso antigo'}`;
  $('con-status').textContent = cx.precisaConectar
    ? (TEXTO_CONECTAR[cx.motivo] || TEXTO_CONECTAR.sem_credencial).explicacao
    : (cx.tipo === 'computador'
      ? `Conectado (${empresa}), com o acesso próprio deste computador.`
      : `Conectado (${empresa}) com o acesso antigo. A troca pelo acesso deste computador é automática.`);
  const formVisivel = cx.precisaConectar || mostrarFormConectar;
  $('form-conectar').classList.toggle('d-none', !formVisivel);
  $('btn-outro-usuario').classList.toggle('d-none', formVisivel);

  // card e aba da impressão
  const imp2 = o.printing || {};
  const impOk = imp2.rodando && !imp2.pausadoPeloUsuario;
  $('dot-imp').className = 'dot ' + (!imp2.impressora ? 'dot-bad' : (imp2.pausadoPeloUsuario ? 'dot-warn' : (impOk ? 'dot-ok' : 'dot-warn')));
  $('card-imp').textContent = !imp2.impressora ? 'Sem impressora' : (imp2.pausadoPeloUsuario ? 'Pausada por você' : (impOk ? 'Automática' : 'Parada'));
  $('card-imp-sub').textContent = imp2.impressora ? (imp2.impressora + ' · hoje: ' + (imp2.impressoesHoje ?? 0) + ' impressas') : 'escolha na aba Impressão';

  $('sw-impressao').checked = !imp2.pausadoPeloUsuario;
  $('imp-resumo').textContent = imp2.impressora
    ? ('Impressora: ' + imp2.impressora + ' · hoje: ' + (imp2.impressoesHoje ?? 0) + ' impressas' + (imp2.ultimaImpressaoEm ? (' · última: ' + new Date(imp2.ultimaImpressaoEm).toLocaleTimeString('pt-BR')) : ''))
    : 'Nenhuma impressora escolhida ainda.';
  const impAlerta = $('imp-alerta');
  const msgImp = imp2.pausadoPeloUsuario
    ? 'Impressão pausada por você — os pedidos aguardam no sistema.'
    : (imp2.ultimoErroImpressao ? ('Último erro: ' + imp2.ultimoErroImpressao.erro) : '');
  impAlerta.textContent = msgImp;
  impAlerta.classList.toggle('d-none', !msgImp);

  // versões e atualização
  $('card-versoes').textContent = `app v${o.appVersion}`;
  const up = o.updater || {};
  const upTxt = {
    idle: 'atualizações automáticas ativas',
    checking: 'buscando atualização…',
    downloading: `baixando atualização ${up.percent ? `(${up.percent}%)` : ''}`,
    downloaded: 'atualização pronta — aplica ao reiniciar',
    up_to_date: 'tudo atualizado',
    error: 'falha na última busca',
    dev: 'modo desenvolvimento'
  }[up.phase] || '';
  $('card-versoes-sub').textContent = upTxt;
  $('upd-estado').textContent = upTxt || '—';
}

/* ── ações: Impressão ── */
async function alternarImpressao() {
  await window.api.togglePrinting();
  pollOverview();
}
$('sw-impressao').addEventListener('change', alternarImpressao);

async function carregarImpressoras() {
  const sel = $('imp-select');
  try {
    const [nomes, atual] = await Promise.all([
      window.api.getPrinters(),
      window.api.getStore('printer')
    ]);
    const larguraSalva = await window.api.getStore('printer_paper_mm');
    $('imp-largura').value = larguraSalva ? String(larguraSalva) : '';
    sel.innerHTML = '<option value="">Selecione a impressora</option>';
    (Array.isArray(nomes) ? nomes : []).forEach((nome) => {
      const opt = document.createElement('option');
      opt.value = nome; opt.textContent = nome;
      if (nome === atual) opt.selected = true;
      sel.appendChild(opt);
    });
    if (sel.options.length <= 1) {
      const opt = document.createElement('option');
      opt.textContent = 'Nenhuma impressora encontrada'; opt.disabled = true;
      sel.appendChild(opt);
    }
  } catch (e) {
    sel.innerHTML = '<option value="">Erro ao listar impressoras</option>';
  }
}

$('btn-imp-refresh').addEventListener('click', carregarImpressoras);

$('imp-largura').addEventListener('change', async () => {
  const r = await window.api.setPaperWidth($('imp-largura').value);
  $('imp-feedback').textContent = r?.printer_paper_mm
    ? ('Largura salva: ' + r.printer_paper_mm + ' mm. Vale para os próximos tickets.')
    : 'Largura: automática (padrão do driver).';
});

$('btn-imp-salvar').addEventListener('click', async () => {
  const nome = $('imp-select').value;
  if (!nome) { $('imp-feedback').textContent = 'Escolha uma impressora na lista.'; return; }
  const r = await window.api.setDefaultPrinter(nome);
  $('imp-feedback').textContent = r?.status === 'success' ? ('Impressora salva: ' + nome + '. Impressão automática ativa.') : (r?.message || 'Erro ao salvar.');
  pollOverview();
});

$('btn-imp-teste').addEventListener('click', async () => {
  const b = $('btn-imp-teste');
  b.disabled = true; b.textContent = 'Imprimindo teste…';
  try {
    const r = await window.api.testPrint();
    $('imp-feedback').textContent = r?.message || '';
  } finally {
    b.disabled = false; b.textContent = 'Teste de impressão';
  }
});

/* ── Papel (v5.1): a impressora diz se tem papel ── */
const PAPEL_DIZ = {
  ok: ['dot-ok', 'Tem papel'], pouco: ['dot-warn', 'Pouco papel'], sem: ['dot-bad', 'Sem papel'], tampa: ['dot-bad', 'Tampa aberta']
};
const PAPEL_CANAL = { serial: 'pela porta serial', usb: 'pela USB', rede: 'pela rede' };

const PAPEL_SENSOR = { provado: ['dot-ok', 'Ela avisa quando acaba'], responde: ['dot-warn', 'Ela responde. Falta o teste 2'] };

function renderPapel(p) {
  const [dot, texto] = PAPEL_DIZ[p.papel] || PAPEL_SENSOR[p.sensor] || ['', 'Ela não avisa quando acaba'];
  $('papel-dot').className = `dot ${dot}`;
  $('papel-agora').textContent = p.simulando ? `${texto} (simulação)` : texto;
  let como = 'Esta impressora ainda não respondeu sobre o papel. O sistema imprime normalmente, mas não tem como saber se o cupom saiu inteiro. Faça o teste 1.';
  if (p.lingua) {
    como = `${p.impressora} responde ${PAPEL_CANAL[p.canal?.tipo] || ''}${p.canal?.porta && p.canal.tipo !== 'rede' ? ` (${p.canal.porta})` : ''}, na língua ${p.lingua}. `
      + ({
        provado: 'Passou no teste sem papel: quando acabar, os pedidos esperam.',
        responde: 'Falta o teste 2, sem papel. Até lá o sistema imprime como sempre e não segura nenhum pedido.',
        desligado: 'O sistema não está usando essa resposta: imprime como sempre.'
      }[p.sensor] || '');
  }
  if (p.ignorado) como = 'Por 12 horas o sistema imprime sem perguntar do papel: alguém mandou imprimir assim mesmo, ou ela acusou falta em três cupons seguidos. O teste 1 volta ao normal.';
  $('papel-como').textContent = como;
  $('btn-papel-trocado').classList.toggle('d-none', !p.simulando);
  $('papel-usar').classList.toggle('d-none', !['provado', 'desligado'].includes(p.sensor)); // sem o teste 2 não há o que ligar
  $('sw-papel').checked = p.sensor !== 'desligado';
}

async function rodarTeste(cenario) {
  const caixa = document.querySelector(`.papel-teste[data-cenario="${cenario}"]`);
  const botao = caixa?.querySelector('button');
  const saida = caixa?.querySelector('.papel-resultado') || document.querySelector('.papel-teste[data-cenario="simular"] .papel-resultado');
  if (botao) botao.disabled = true;
  saida.className = 'papel-resultado';
  saida.textContent = 'Testando…';
  try {
    const r = await window.api.testarPapel(cenario);
    saida.textContent = `${r.ok ? '✔' : '✖'} ${r.texto}`;
    saida.classList.add(r.ok ? 'passou' : 'falhou');
  } catch (e) {
    saida.textContent = '✖ Não deu para testar. Tente de novo.';
    saida.classList.add('falhou');
  } finally {
    if (botao) botao.disabled = false;
    pollOverview();
  }
}

document.querySelectorAll('.papel-teste').forEach((caixa) => {
  caixa.querySelector('button').addEventListener('click', () => rodarTeste(caixa.dataset.cenario));
});
$('btn-papel-trocado').addEventListener('click', () => rodarTeste('papel_trocado'));
$('sw-papel').addEventListener('change', async (e) => { await window.api.usarSensorPapel(e.target.checked); pollOverview(); });
async function imprimirAssimMesmo() { await window.api.imprimirAssimMesmo(); pollOverview(); }

/* ── Configurações: tela Conectar (usuário e senha → token deste computador) ── */
$('btn-outro-usuario').addEventListener('click', () => {
  mostrarFormConectar = true;
  renderTudo();
  $('con-usuario').focus();
});

$('form-conectar').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const botao = $('btn-conectar');
  const erro = $('con-erro');
  erro.classList.add('d-none');
  $('con-feedback').textContent = 'Conectando…';
  botao.disabled = true;
  try {
    const r = await window.api.conectar($('con-usuario').value.trim(), $('con-senha').value);
    if (r?.ok) {
      $('con-feedback').textContent = `Conectado! Este computador imprime os pedidos da empresa ${r.idempresa}.`;
      mostrarFormConectar = false;
      await pollOverview();
      if (!overview?.printing?.impressora) irParaAba('impressao');
    } else {
      $('con-feedback').textContent = '';
      erro.textContent = r?.mensagem || 'Não foi possível conectar. Tente de novo.';
      erro.classList.remove('d-none');
    }
  } catch (e) {
    $('con-feedback').textContent = '';
    erro.textContent = 'Não foi possível conectar. Tente de novo.';
    erro.classList.remove('d-none');
  } finally {
    $('con-senha').value = ''; // a senha não fica nem na tela
    botao.disabled = false;
  }
});

$('btn-buscar-updates').addEventListener('click', async () => {
  const r = await window.api.checkUpdates();
  $('upd-estado').textContent = r?.message || 'Buscando…';
});

/* ── Ajuda ── */
$('btn-diagnostico').addEventListener('click', async () => {
  const texto = await window.api.getDiagnostics();
  try {
    await navigator.clipboard.writeText(texto);
    $('diag-feedback').textContent = 'Copiado! Cole na conversa com o suporte.';
  } catch (_e) {
    $('diag-feedback').textContent = 'Não consegui copiar — veja o console.';
    console.log(texto);
  }
  setTimeout(() => { $('diag-feedback').textContent = ''; }, 6000);
});

$('sw-tecnico').addEventListener('change', (ev) => {
  $('area-tecnica').classList.toggle('d-none', !ev.target.checked);
});

$('btn-ver-logs').addEventListener('click', () => window.api.openLogViewer());
$('btn-pasta-logs').addEventListener('click', () => window.api.openLogsFolder());

/* ── loop ── */
pollOverview();
setInterval(pollOverview, 4000);
