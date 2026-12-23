// core/impressora/testePapel.js
// v5.1 — os cenários da tela Papel (pedido do João, 22/12/2026). Os três primeiros são com a impressora de verdade;
// `simular` mostra o aviso, a fila segurada e a 2ª VIA sem ninguém mexer na bobina.
const Store = require('electron-store');
const sensor = require('./sensorPapel');
const guarda = require('./guardaPapel');
const confirmacao = require('./confirmacao');
const imprimirHTML = require('./imprimirHtml');
const { info } = require('../utils/printerLogger');

const store = new Store();
const DIZ = { ok: 'tem papel', pouco: 'pouco papel', sem: 'sem papel', tampa: 'tampa aberta' };

/** Imprime e espera sair da fila do Windows, como no pedido de verdade. O comprido dá tempo de abrir a tampa. */
async function imprimirTeste(impressora, linhas, titulo) {
  const documento = `jv-teste-${Date.now()}`;
  const corpo = Array.from({ length: linhas }, (_, i) => `linha ${String(i + 1).padStart(2, '0')} de ${linhas}`).join('<br>');
  const html = `<title>${documento}</title><style>body{margin:0}</style><div style="font-family:monospace;font-size:14px;width:100%">`
    + `<b style="font-size:18px">TESTE DE PAPEL</b><br>${titulo}<br>${new Date().toLocaleString('pt-BR')}<br>`
    + `--------------------------<br>${corpo}<br>--------------------------<br>FIM DO TESTE</div>`;
  const largura = Number(store.get('printer_paper_mm')) || null;
  const soltar = await sensor.pegar();
  try {
    await imprimirHTML({ msg: html, printerName: impressora, paperWidthMm: largura });
    await confirmacao.rastrearJob({ impressora, documento });
  } finally { soltar(); }
  return { idprint: null, documento, impressora, html };
}

const CENARIOS = {
  async com_papel(impressora) {
    guarda.voltarAPerguntar();
    const r = await sensor.descobrir(impressora, { forcar: true });
    if (!r.papel) return { ok: false, texto: `A impressora não respondeu: ${r.motivo || 'ficou calada'}. O sistema continua imprimindo, mas não tem como saber se o papel acabou.` };
    await guarda.ler(impressora); // aparece na tela
    const ok = r.papel === 'ok' || r.papel === 'pouco';
    return { ok, texto: ok ? `Ela respondeu: ${DIZ[r.papel]}.` : `Ela respondeu "${DIZ[r.papel]}", mas era para ter papel. Confira a bobina e a tampa e teste de novo.` };
  },
  async sem_papel(impressora) {
    const papel = await sensor.provarSemPapel(impressora);
    if (!papel) return { ok: false, texto: 'Não deu para falar com ela. Coloque a bobina, faça o teste 1 e volte aqui.' };
    if (papel === 'calada') return { ok: true, texto: 'Sem papel ela para de responder. O sistema aprendeu: de agora em diante, quando ela calar, os pedidos esperam.' };
    const ok = papel === 'sem' || papel === 'tampa';
    return { ok, texto: ok ? `Ela percebeu: ${DIZ[papel]}. De agora em diante, quando acabar, os pedidos esperam e saem sozinhos.` : 'Sem a bobina, ela ainda diz que tem papel. O sistema não vai confiar nessa resposta: continua imprimindo como sempre.' };
  },
  async acabar_no_meio(impressora) {
    guarda.voltarAPerguntar(); // quem repete o teste não pode parecer um sensor doido
    const cupom = await imprimirTeste(impressora, 70, 'Abra a tampa enquanto imprime');
    const inteiro = await guarda.saiuInteiro(impressora);
    if (inteiro === false) {
      guarda.guardar({ ...cupom, vias: 1 });
      return { ok: true, texto: guarda.estado().conferir
        ? 'Percebeu que ela parou de responder no meio do cupom. Feche a tampa com a bobina no lugar: os pedidos voltam a sair. Este cupom não se repete: num pedido de verdade, ele ficaria com erro para a loja conferir.'
        : 'Percebeu que o cupom saiu cortado. Feche a tampa com a bobina no lugar: ele sai de novo, inteiro, com 2ª VIA.' };
    }
    return { ok: false, texto: inteiro ? 'Para ela, o cupom saiu inteiro. Se você abriu a tampa, tente de novo abrindo mais cedo.' : 'Ela não respondeu depois do cupom. Faça antes os testes 1 e 2.' };
  },
  async simular(impressora) {
    const cupom = await imprimirTeste(impressora, 6, 'Simulação: vamos fingir que o papel acabou aqui');
    guarda.simular('sem');
    await guarda.ler(impressora);
    guarda.guardar({ ...cupom, vias: 1 });
    return { ok: true, texto: 'Fingindo que o papel acabou: os pedidos novos estão esperando. Clique em "Pronto, troquei o papel" (ou espere 3 minutos).' };
  },
  async papel_trocado() {
    guarda.simular(null);
    return { ok: true, texto: 'O cupom sai de novo, com 2ª VIA no topo, e a fila volta ao normal.' };
  },
};

let testando = false;
/** Roda um cenário na impressora escolhida, um por vez. Nunca lança: a tela mostra o texto. */
async function testar(cenario) {
  const impressora = String(store.get('printer') || '');
  if (!Object.hasOwn(CENARIOS, cenario)) return { ok: false, texto: 'Teste desconhecido.' };
  if (!impressora) return { ok: false, texto: 'Escolha a impressora na aba Impressão primeiro.' };
  if (testando) return { ok: false, texto: 'Espere o outro teste terminar.' };
  if (guarda.segurando() && cenario !== 'papel_trocado') return { ok: false, texto: 'Os pedidos estão esperando papel agora. Troque a bobina antes de testar.' };
  testando = true;
  let r;
  try { r = await CENARIOS[cenario](impressora); } catch (e) { r = { ok: false, texto: `Não deu para testar: ${e?.message || e}` }; } finally { testando = false; }
  info('Teste de papel', { metadata: { cenario, impressora, ...r, sensor: sensor.saber(impressora) } }); // vai junto quando o painel pede os logs
  return r;
}

module.exports = { testar };
