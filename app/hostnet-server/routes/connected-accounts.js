const { loadUsers, findUser, verifyPassword } = require('../lib/users');
const { decryptToken } = require('../lib/token-crypto');
const { getPageAvatar, getInstagramAvatar } = require('../lib/meta');
const { getChannelInfo, refreshAccessToken: refreshYouTubeToken } = require('../lib/youtube');
const { getPostizIntegrations } = require('../lib/postiz');

// Páginas que são do próprio Franklin (Franklin, 2026-12-16): a autorização
// da Meta dele traz junto as Páginas dos clientes (Kleber, RJ Inox, JK, Ales
// Lux...), mas na tela de postar do admin só aparecem estas. Pra postar por
// um cliente, ele entra na conta do cliente.
const ADMIN_MINHAS_PAGINAS = ['426448331104933' /* Franklin Morais */, '1300025049869047' /* Academia VIP Saúde */];

// Lista achatada de todas as contas conectadas de um cliente, com nome e
// foto de perfil buscados ao vivo em cada rede (nunca ficam salvos, porque
// mudam com o tempo). Cada plataforma que falhar (token vencido demais,
// rede fora do ar, etc.) some da lista silenciosamente em vez de derrubar
// as outras — mesmo padrão de graphGetSafe já usado no resto do projeto.
async function accountsForUser(user) {
  const accounts = [];
  const conn = user.connections || {};

  if (Array.isArray(conn.meta?.pages)) {
    await Promise.all(
      conn.meta.pages.map(async (page) => {
        let pageAccessToken = null;
        try {
          pageAccessToken = decryptToken(page.pageAccessToken);
        } catch {
          // token ilegível (ex: cifrado com chave antiga) — sem foto, mantém o nome
        }

        let fbAvatar = null;
        let igAvatar = null;
        if (pageAccessToken) {
          [fbAvatar, igAvatar] = await Promise.all([
            getPageAvatar(pageAccessToken, page.pageId),
            page.instagramBusinessId ? getInstagramAvatar(pageAccessToken, page.instagramBusinessId) : Promise.resolve(null),
          ]);
        }

        const outroCliente = user.client === 'frank' && !ADMIN_MINHAS_PAGINAS.includes(String(page.pageId));
        accounts.push({ platform: 'facebook', name: page.pageName || 'Facebook', avatarUrl: fbAvatar, ...(outroCliente ? { outroCliente: true } : {}) });
        if (page.instagramBusinessId) {
          accounts.push({
            platform: 'instagram',
            name: page.instagramUsername || page.pageName || 'Instagram',
            avatarUrl: igAvatar,
            ...(outroCliente ? { outroCliente: true } : {}),
          });
        }
      })
    );
  }

  // TikTok conectado direto (conn.tiktok) não aparece mais aqui de propósito
  // — 2026-09-08, ver lib/auto-publish.js: a API direta do TikTok está
  // desativada (o app ainda não passou pela revisão do TikTok), então
  // publicar só funciona pela versão "via Postiz" (postizAccountsForUser
  // abaixo). Mostrar as duas juntas duplicava a mesma conta na tela (2
  // contas reais viravam 4 tiles). Quando a revisão do TikTok sair e a API
  // direta voltar a ser usada em auto-publish.js, reative este bloco.

  if (conn.youtube) {
    let name = null;
    let avatarUrl = null;
    try {
      let accessToken = decryptToken(conn.youtube.accessToken);
      if (Date.now() >= conn.youtube.expiresAt - 60000) {
        const refreshToken = decryptToken(conn.youtube.refreshToken);
        const refreshed = await refreshYouTubeToken(refreshToken);
        accessToken = refreshed.accessToken;
      }
      const info = await getChannelInfo(accessToken);
      name = info.title;
      avatarUrl = info.avatarUrl;
    } catch {
      // Autorização vencida/revogada (ex: invalid_grant): avisa em vez de
      // fingir que está tudo certo (Franklin, 2026-11-20).
      name = '⚠️ vencido — desconecte e conecte de novo';
    }
    accounts.push({ platform: 'youtube', name: name || 'YouTube', avatarUrl });
  }

  if (conn.telegram) {
    accounts.push({
      platform: 'telegram',
      name: conn.telegram.title || conn.telegram.username || 'Telegram',
      avatarUrl: null, // API do Telegram não entrega foto direto, fica com o ícone da rede
    });
  }

  if (conn.wordpress) {
    accounts.push({
      platform: 'wordpress',
      name: conn.wordpress.name || conn.wordpress.siteUrl || 'WordPress',
      avatarUrl: null,
    });
  }

  return accounts;
}

// Contas que publicam de verdade, mas por fora do fluxo de OAuth do app —
// hoje só usado como solução provisória enquanto uma conexão direta não sai
// (ex: Facebook/Instagram do Kleber, publicando via Postiz até a conexão
// direta ser concluída). Marcado manualmente em `user.postizConnections`
// (lista de `{ platform, integrationId }`, nunca inferido) — mesmo padrão
// pra qualquer cliente futuro nessa mesma situação. Sem token nenhum aqui,
// só o nome/foto reais buscados na Postiz (via integrationId) pra exibição
// honesta na aba Redes — não entra no composer de publicação do app.
function postizAccountsForUser(user, postizIntegrations) {
  const entries = Array.isArray(user.postizConnections) ? user.postizConnections : [];
  return entries.map((entry) => {
    const platform = typeof entry === 'string' ? entry : entry.platform;
    const integrationId = typeof entry === 'string' ? null : entry.integrationId;
    const match = integrationId ? postizIntegrations.find((i) => i.id === integrationId) : null;
    return {
      platform,
      name: (match && match.name) || user.name || user.client,
      avatarUrl: (match && match.picture) || null,
    };
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const { identifier, password } = req.body || {};
  const users = await loadUsers();

  let targetUsers;
  let isAdmin = false;
  let tiktokBeta = false;
  let tiktokDirect = [];

  if (process.env.APP_PASSPHRASE && password === process.env.APP_PASSPHRASE) {
    // Login legado (senha mestra): mesmo comportamento de social-report.js —
    // conta como admin e enxerga todo mundo, inclusive a conta real do
    // Franklin (franklinmbe@gmail.com) já presente em `users`.
    isAdmin = true;
    targetUsers = users;
  } else {
    const user = findUser(users, identifier);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'E-mail/telefone ou senha incorretos' });
      return;
    }
    isAdmin = user.client === 'frank';
    targetUsers = isAdmin ? users : [user];
    // Conexão do TikTok liberada só pra contas de teste (ver tiktok-oauth-start.js).
    tiktokBeta = isAdmin || !!user.tiktokBeta;
    // Conta do TikTok conectada direto (só aparece pra contas de teste — a
    // postagem é pela tela própria tiktok-postar.html, não pelo composer).
    if (tiktokBeta) {
      const rawTk = user.connections && user.connections.tiktok;
      tiktokDirect = (Array.isArray(rawTk) ? rawTk : rawTk ? [rawTk] : []).map((a) => a.displayName || 'TikTok');
    }
  }

  try {
    const postizIntegrations = await getPostizIntegrations();
    const groups = await Promise.all(
      targetUsers.map(async (u) => ({
        client: u.client,
        name: u.name,
        identifier: u.identifier,
        plan: u.plan,
        accounts: await accountsForUser(u),
        postizAccounts: postizAccountsForUser(u, postizIntegrations),
      }))
    );
    const accounts = groups.flatMap((g) => g.accounts.map((a) => ({ ...a, client: g.client })));
    const postizAccounts = groups.flatMap((g) => g.postizAccounts.map((a) => ({ ...a, client: g.client })));
    // Nome de exibição por cliente, pra agrupar a aba Redes em seções
    // (uma por cliente) quando o admin vê mais de uma conta ao mesmo tempo.
    // Prefere o nome real do negócio (o nome da própria conta conectada,
    // ex: "Kleber Materiais de Construção") ao nome de cadastro genérico
    // (ex: "Klebernascimentodarocha", derivado automaticamente do e-mail).
    const clients = groups.map((g) => {
      if (g.client === 'frank') return { client: g.client, name: 'Franklin' };
      const rawBusinessName = (g.accounts[0] && g.accounts[0].name) || (g.postizAccounts[0] && g.postizAccounts[0].name);
      const businessName = rawBusinessName && rawBusinessName.trim();
      return { client: g.client, name: businessName || g.name || g.client, vendorName: g.name };
    });
    // Quando duas ou mais contas de clientes diferentes compartilham a mesma
    // conta real (ex: os vendedores da Rjinox publicando todos na mesma
    // Página via Postiz), o nome do negócio sozinho não distingue quem é
    // quem na aba Redes — desempata acrescentando o nome individual de
    // cadastro daquele vendedor (achado real 2026-09-16: 4 seções idênticas
    // "RJ INOX Cozinhas industriais" sem indicar qual vendedor era qual).
    const nameCounts = {};
    clients.forEach((c) => {
      const key = c.name.toLowerCase();
      nameCounts[key] = (nameCounts[key] || 0) + 1;
    });
    clients.forEach((c) => {
      const key = c.name.toLowerCase();
      if (nameCounts[key] > 1 && c.vendorName && c.vendorName.toLowerCase() !== key) {
        c.name = `${c.name} — ${c.vendorName}`;
      }
      delete c.vendorName;
    });
    // Clientes já liberados (admin_set_account) mas que ainda não conectaram
    // nenhuma rede social de verdade (nem via OAuth, nem via Postiz) — pra
    // aparecerem como "pendente" na aba Redes do Franklin assim que ele
    // libera o acesso, mesmo sem token ainda.
    const pendingClients = isAdmin
      ? groups
          .filter((g) => g.client !== 'frank' && g.accounts.length === 0 && g.postizAccounts.length === 0)
          .map((g) => ({ client: g.client, name: g.name, identifier: g.identifier, plan: g.plan }))
      : [];
    // Google (Analytics + Meu Negócio): fica fora de "accounts" de propósito
    // — não é rede de postagem, então não entra no composer.
    const me = findUser(users, identifier);
    const g = me && me.connections && me.connections.google;
    const google = g ? [g.email || 'Google'] : [];
    // Google Ads só conta como conectado se a autorização incluiu o escopo
    // adwords (conexões de antes de 21/11 precisam conectar de novo).
    const googleAds = g && String(g.scope || '').includes('auth/adwords') ? [g.email || 'Google'] : [];
    // Meta Ads (Franklin, 2026-11-22): conectado quando a conexão do Meta
    // trouxe contas de anúncio (ads_management), ou quando a equipe liberou
    // uma conta de anúncio pra esse cliente (virarAnuncio.adAccountId).
    const metaConn = me && me.connections && me.connections.meta;
    const adsList = (metaConn && metaConn.ads && metaConn.ads.adAccounts) || [];
    const metaAds = adsList.length
      ? adsList.slice(0, 3).map((a) => a.name || ('act ' + a.id))
      : (me && me.virarAnuncio && me.virarAnuncio.adAccountId ? ['conta liberada pela equipe'] : []);
    res.status(200).json({ ok: true, admin: isAdmin, tiktokBeta, tiktokDirect, accounts, postizAccounts, pendingClients, clients, google, googleAds, metaAds });
  } catch (error) {
    res.status(500).json({ error: error.message || 'Falha ao carregar contas conectadas' });
  }
};
