const { loadUsers, findUser, verifyPassword } = require('../lib/users');
const { PLAN_LIMITS } = require('../lib/plan-limits');
const { getMediaStatsByClient, emptyStats } = require('../lib/admin-media-stats');
const { getMediaUsage } = require('../lib/media-quota');

// Preço mensal fixo por plano (ver app/public/index.html, cards de plano) —
// Personalizado é "sob consulta", sem preço fixo, não entra na receita estimada.
const { faturamentoMensal, contratoDe } = require('../lib/faturamento');
// teste7dias (Teste Grátis 7 Dias) não entra no PLAN_PRICES — é gratuito.

// Relatório administrativo, conta por conta: identidade, plano, login
// (última vez + quantidade) e uso (pedidos, fotos, vídeos). Mais campos
// entram conforme o Franklin for pedindo (ver app/public/relatorio.html).
// Nunca devolve passwordHash nem senha em texto puro — a senha do cliente
// nunca é armazenada em nenhum lugar, só o hash (scrypt, irreversível), então
// não existe "mostrar a senha" possível aqui, nem em uma versão futura disso.
function creditosDe(u) {
  const uso = getMediaUsage(u);
  const comprados = Math.max(0, Number(u.creditos) || 0);
  if (!uso) return { semTeto: true, comprados };
  if (!uso.creditos) {
    // Teste grátis de 7 dias: conta imagens/vídeos, não créditos.
    return { teste: true, periodo: uso.periodo, images: uso.images, videos: uso.videos, comprados };
  }
  const used = uso.creditos.used || 0;
  const limit = uso.creditos.limit || 0;
  return {
    used, limit, sobram: Math.max(0, limit - used), comprados,
    images: (uso.images && uso.images.used) || 0,
    videos: (uso.videos && uso.videos.used) || 0,
    motion: (uso.motion && uso.motion.used) || 0,
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  // Senha mestra (legado) ou a conta frank (o Relatório administrativo agora
  // fica no fim do Painel de Controle, que entra com e-mail/telefone + senha).
  const { passphrase, identifier, password } = req.body || {};
  const users = await loadUsers();
  const master = process.env.APP_PASSPHRASE;
  let isAdmin = !!master && (passphrase === master || password === master);
  if (!isAdmin && identifier && password) {
    const user = findUser(users, identifier);
    isAdmin = !!user && user.client === 'frank' && verifyPassword(password, user.passwordHash);
  }
  if (!isAdmin) {
    res.status(401).json({ error: 'Senha mestra incorreta' });
    return;
  }

  // Fotos/vídeos feitos por nós x que chegaram prontos, contados nas pastas
  // de pedido do GitHub. Se o GitHub falhar, o relatório sai sem esse bloco.
  let mediaStats = null;
  try {
    mediaStats = await getMediaStatsByClient();
  } catch (error) {
    console.warn(`[admin-report] contagem de mídia falhou: ${error.message}`);
  }

  const accounts = users.map((u) => {
    const connections = Object.keys(u.connections || {});
    const limit = PLAN_LIMITS[u.plan];
    const postizRedes = (u.postizConnections || []).map((c) => `${typeof c === 'string' ? c : c.platform || 'rede'} (Postiz)`);
    return {
      media: mediaStats ? mediaStats[u.client] || emptyStats() : null,
      redes: [...connections, ...postizRedes],
      name: u.name,
      identifier: u.identifier,
      altIdentifier: u.altIdentifier || '',
      client: u.client,
      plan: u.plan || '',
      createdAt: u.createdAt || null,
      lastLogin: u.lastLogin || null,
      loginCount: u.loginCount || 0,
      totalPedidos: (u.stats && u.stats.totalPedidos) || 0,
      fotos: (u.stats && u.stats.fotos) || 0,
      videos: (u.stats && u.stats.videos) || 0,
      lastRequestAt: (u.stats && u.stats.lastRequestAt) || null,
      connections,
      networksLabel: limit ? `${connections.length}/${limit}` : `${connections.length}`,
      contrato: (contratoDe(u.client) || {}).nome || null,
      // Créditos do mês (Franklin, 2026-12-15): quanto gastou e quanto sobra do plano,
      // mais os créditos comprados (não vencem). null = sem teto (admin frank).
      creditos: creditosDe(u),
      // Vencimentos e pagamentos (Franklin, 2026-11-24): painel mostra quem paga, quem está em teste e quem venceu.
      cobranca: {
        teste: !!u.teste, testeAte: u.testeAte || null, testeCortadoEm: u.testeCortadoEm || null,
        planoPagoDesde: u.planoPagoDesde || null, renovacaoEm: u.renovacaoEm || null,
        semVencimento: !!u.semVencimento, nota: u.cobrancaNota || '',
      },
    };
  });

  // Só clientes de verdade entram na receita/plano (o próprio Franklin loga
  // como 'frank' via senha mestra e não é uma conta de cliente contratante).
  const clientAccounts = accounts.filter((a) => a.client !== 'frank');
  const planBreakdown = {};
  let semPlanoDefinido = 0;
  for (const acc of clientAccounts) {
    if (!acc.plan) {
      semPlanoDefinido += 1;
      continue;
    }
    planBreakdown[acc.plan] = (planBreakdown[acc.plan] || 0) + 1;
  }

  // Faturamento real: mão de obra (50% do investimento em anúncios) + planos
  // pagos marcados à mão. Ver lib/faturamento.js.
  const faturamento = await faturamentoMensal(users.filter((u) => u.client !== 'frank'));
  const estimatedMRR = faturamento.total;

  const now = Date.now();
  const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
  const inactivos30dias = clientAccounts.filter((a) => !a.lastLogin || now - new Date(a.lastLogin).getTime() > THIRTY_DAYS).length;
  const nuncaFezPedido = clientAccounts.filter((a) => a.totalPedidos === 0).length;

  res.status(200).json({
    ok: true,
    total: accounts.length,
    loggedAtLeastOnce: accounts.filter((a) => a.lastLogin).length,
    estimatedMRR,
    faturamento,
    planBreakdown,
    semPlanoDefinido,
    inactivos30dias,
    nuncaFezPedido,
    accounts,
  });
};
