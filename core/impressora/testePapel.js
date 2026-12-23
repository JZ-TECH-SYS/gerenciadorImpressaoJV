// core/impressora/testePapel.js
// v5.1 — os cenários da tela Papel (pedido do João, 22/12/2026). Os três primeiros são com a impressora de verdade;
// `simular` mostra o aviso, a fila segurada e a 2ª VIA sem ninguém mexer na bobina.
const Store = require('electron-store');
const sensor = require('./sensorPapel');
const guarda = require('./guardaPapel');
const imprimirHTML = require('./imprimirHtml');
const { info } = require('../utils/printerLogger');

const store = new Store();
const DIZ = { ok: 'tem papel', pouco: 'pouco papel', sem: 'sem papel', tampa: 'tampa aberta' };

/** Cupom de teste. O comprido leva uns segundos para sair: dá tempo de abrir a tampa. */
function cupomDeTeste(linhas, titulo) {
  const hora = new Date().toLocaleString('pt-BR');
  const corpo = Array.from({ length: linhas }, (_, i) => `linha ${String(i + 1).padStart(2, '0')} de ${linhas}`).join('<br>');
  return `<style>body{margin:0}</style><div style="font-family:monospace;font-size:14px;width:100%"><b style="font-size:18px">TESTE DE PAPEL</b><br>${titulo}<br>${hora}<br>--------------------------<br>${corpo}<br>--------------------------<br>FIM DO TESTE</div>`;
}

async function imprimirTeste(impressora, linhas, titulo) {
  const html = cupomDeTeste(linhas, titulo);
  const largura = Number(store.get('printer_paper_mm')) || null;
  const soltar = await sensor.pegar();
  try { await imprimirHTML({ msg: html, printerName: impressora, paperWidthMm: largura }); } finally { soltar(); }
  return { idprint: null, documento: null, impressora, html, largura };
}

const CENARIOS = {
  async com_papel(impressora) {
    guarda.voltarAPerguntar();
    const r = await sensor.descobrir(impressora);
    if (!r.lingua) return { ok: false, texto: `A impressora não respondeu: ${r.motivo || 'sem resposta'}. O sistema continua imprimindo, mas não tem como saber se o papel acabou.` };
    const ok = r.papel === 'ok' || r.papel === 'pouco';
    return { ok, texto: ok ? `Ela respondeu: ${DIZ[r.papel]}.` : `Ela respondeu "${DIZ[r.papel]}", mas era para ter papel. Confira a bobina e a tampa.` };
  },
  async sem_papel(impressora) {
    const papel = await sensor.ler(impressora);
    if (!papel) return { ok: false, texto: 'Ela não respondeu. Faça primeiro o teste com papel.' };
    const ok = papel === 'sem' || papel === 'tampa';
    sensor.provar(impressora, ok);
    return { ok, texto: ok ? `Percebeu: ${DIZ[papel]}.` : 'Sem a bobina, ela ainda diz que tem papel. O sistema não vai confiar nessa resposta.' };
  },
  async acabar_no_meio(impressora) {
    const cupom = await imprimirTeste(impressora, 70, 'Abra a tampa enquanto imprime');
    const inteiro = await guarda.saiuInteiro(impressora);
    if (inteiro === false) {
      guarda.guardar({ ...cupom, cortado: true });
      return { ok: true, texto: 'Percebeu que o cupom saiu cortado. Coloque o papel e feche a tampa: ele sai de novo inteiro, com 2ª VIA.' };
    }
    return { ok: false, texto: inteiro ? 'O cupom saiu inteiro. Tente de novo abrindo a tampa mais cedo.' : 'Ela não respondeu depois do cupom. Faça antes os dois primeiros testes.' };
  },
  async simular(impressora) {
    const cupom = await imprimirTeste(impressora, 12, 'Simulação: vamos fingir que o papel acabou');
    guarda.simular('sem');
    guarda.guardar({ ...cupom, cortado: true });
    return { ok: true, texto: 'Fingindo que o papel acabou. Os pedidos novos estão esperando. Clique em "Pronto, troquei o papel".' };
  },
  async papel_trocado() {
    guarda.simular(null);
    return { ok: true, texto: 'O cupom vai sair de novo, com 2ª VIA no topo, e a fila volta ao normal.' };
  },
};

/** Roda um cenário na impressora escolhida. Nunca lança: a tela mostra o texto. */
async function testar(cenario) {
  const impressora = String(store.get('printer') || '');
  if (!CENARIOS[cenario]) return { ok: false, texto: 'Teste desconhecido.' };
  if (!impressora) return { ok: false, texto: 'Escolha a impressora na aba Impressão primeiro.' };
  let r;
  try { r = await CENARIOS[cenario](impressora); } catch (e) { r = { ok: false, texto: `Não deu para testar: ${e?.message || e}` }; }
  info('Teste de papel', { metadata: { cenario, impressora, ...r } }); // vai junto quando o painel pede os logs
  return r;
}

module.exports = { testar, cupomDeTeste };
