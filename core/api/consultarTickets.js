const { warn, error, debug } = require('../utils/printerLogger');
const tokenDoComputador = require('./tokenDoComputador');

const { maquina, VERSAO } = tokenDoComputador;

// v4.1: além dos tickets, as chaves novas (e opcionais) do contrato. API antiga
// sem elas = fluxo antigo: sem rastreio nem resultado.
const VAZIO = { tickets: [], idprint: null, confirmar: false, cmd: null };
let semCredencial = false;

async function consultarTickets() {
  // v5.0: token do computador quando existe, senão o antigo (apiToken).
  const cred = tokenDoComputador.credencial();
  if (!cred) {
    if (!semCredencial) {
      warn('Sem endereço, empresa ou token da API: aguardando a conexão deste computador', {
        metadata: { area: 'consultarTickets' }
      });
    }
    semCredencial = true;
    return VAZIO;
  }
  semCredencial = false;
  if (!tokenDoComputador.consultaLiberada()) return VAZIO; // credencial recusada: 1 consulta por minuto

  try {
    const res = await fetch(`${cred.apiUrl}cronImpressaoDiretav3/${cred.idempresa}`, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cred.token}`,
        // v4.1: gerenciador que confirma o papel (contrato §1)
        'X-JV-Confirma': '1',
        'X-JV-Maquina': maquina(),
        'X-JV-Versao': VERSAO
      }
    });
    tokenDoComputador.observar(res.status, cred.tipo, true);
    const data = await res.json();
    if (!res.ok) {
      warn('Resposta não esperada da API', {
        metadata: { status: res.status, body: data }
      });
    }
    const result = data?.result || {};
    const tickets = Array.isArray(result.texto) ? result.texto : [];
    if (tickets.length) {
      debug('Tickets recebidos', {
        metadata: { quantidade: tickets.length, origem: cred.apiUrl }
      });
    }
    return {
      tickets,
      idprint: result.idprint ?? null,
      confirmar: result.confirmar === true,
      cmd: result.cmd || null
    };

  } catch (e) {
    error("Erro ao consultar API", {
      metadata: { area: 'consultarTickets', error: e }
    });
    return VAZIO;
  }
}

module.exports = consultarTickets;
