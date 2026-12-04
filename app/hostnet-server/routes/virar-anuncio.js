// Painel "Virar anúncio" — ver lib/virar-anuncio.js.
// action: 'listar' (postagens + histórico), 'virar' (mediaId), 'clientes' (admin)
const { loadUsers, findUser, verifyPassword } = require('../lib/users');
const { listarPostagens, listarPostagensFacebook, virarAnuncio, virarAnuncioFacebook, historico } = require('../lib/virar-anuncio');
const { avisarAdmin } = require('../lib/avisar-admin');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const { identifier, password, action, mediaId, client, teste, rede, audio } = req.body || {};
  const fb = rede === 'facebook';
  // Janelas = redes que a pessoa tem conectadas (Franklin, 18/11)
  const redesConectadas = (u) => {
    const c = (u && u.connections) || {};
    const pages = (c.meta && c.meta.pages) || [];
    const out = [];
    if (pages.some((p) => p.instagramBusinessId)) out.push('instagram');
    if (pages.length) out.push('facebook');
    const pz = (u && u.postizConnections) || {};
    if ((Array.isArray(c.tiktok) && c.tiktok.length) || pz.tiktok) out.push('tiktok');
    if (c.youtube) out.push('youtube');
    return out;
  };
  const users = await loadUsers();

  let me = null;
  let isAdmin = false;
  if (process.env.APP_PASSPHRASE && password === process.env.APP_PASSPHRASE) {
    isAdmin = true;
    me = users.find((u) => u.client === 'frank');
  } else {
    me = findUser(users, identifier);
    if (!me || !verifyPassword(password, me.passwordHash)) {
      return res.status(401).json({ error: 'E-mail/telefone ou senha incorretos' });
    }
    isAdmin = me.client === 'frank';
  }

  if (action === 'clientes') {
    if (!isAdmin) return res.status(403).json({ error: 'Só o admin' });
    const lista = users
      .filter((u) => u.client !== 'frank' && u.connections && u.connections.meta && (u.connections.meta.pages || []).length)
      .map((u) => ({ client: u.client, name: u.name }));
    return res.json({ ok: true, clientes: lista });
  }

  // admin pode agir por um cliente; cliente só por ele mesmo
  const alvo = isAdmin && client ? users.find((u) => u.client === client) : me;
  if (!alvo) return res.status(404).json({ error: 'Cliente não encontrado' });

  try {
    // Relatório da postagem: o anúncio da caixinha "Virar anúncio" já saiu? (Franklin 26/11/2026)
    if (action === 'status') {
      const { lerStatus } = require('../lib/virar-anuncio');
      const pasta = String((req.body || {}).pasta || '').replace(/[^\w-]/g, '');
      return res.json({ ok: true, status: pasta ? await lerStatus(alvo.client, pasta) : null });
    }
    if (action === 'virar') {
      // audio: 'sem' ou música liberada — só depois que o Meta recusou pela música (Franklin, 04/12)
      const opcoes = { teste: Boolean(teste && isAdmin), users, audio: audio ? String(audio) : undefined };
      let r;
      try {
        r = fb ? await virarAnuncioFacebook(alvo, mediaId, opcoes) : await virarAnuncio(alvo, mediaId, opcoes);
      } catch (e) {
        const { ehErroMusica, musicasLiberadas } = require('../lib/virar-anuncio');
        if (!audio && ehErroMusica(e)) {
          r = { ok: false, musica: true, mensagem: 'O Meta não deixa anunciar esse vídeo por causa da música (ela tem direitos autorais e não é liberada para anúncio). Sua postagem normal continua no ar. Você quer anunciar sem a música, trocar por uma música liberada, ou não anunciar?', musicas: musicasLiberadas() };
        } else throw e;
      }
      if (r.musica) avisarAdmin(`🎵 ${alvo.name || alvo.client}: o Meta recusou o anúncio por causa da música. O app perguntou se quer anunciar sem a música, trocar ou não anunciar.`).catch(() => {});
      if (r.ok && !r.teste) {
        const extra = (r.pausado ? ` Pausado para abrir espaço: "${r.pausado.nome}".` : '')
          + (r.audio ? (r.audio === 'sem' ? ' (vídeo SEM a música original)' : ` (música trocada por ${r.audio})`) : '');
        avisarAdmin(`📢 ${alvo.name || alvo.client} virou anúncio pelo app: "${r.anuncioNome}" na campanha "${r.campanha}".${extra} Post: ${r.link}`).catch(() => {});
      }
      return res.json(r);
    }
    const manual = rede === 'tiktok' || rede === 'youtube';
    const listar = manual
      ? Promise.resolve({ ok: false, manual: true, mensagem: rede === 'tiktok'
        ? 'Anúncio no TikTok Ads: por enquanto a nossa equipe monta para você. Fale com a administração e diga qual vídeo quer anunciar.'
        : 'Anúncio no YouTube (Google Ads): por enquanto a nossa equipe monta para você. Fale com a administração e diga qual vídeo quer anunciar.' })
      : fb ? listarPostagensFacebook(alvo, users) : listarPostagens(alvo, users);
    const [lista, hist] = await Promise.all([listar, historico(alvo.client)]);
    return res.json({ ...lista, historico: hist, client: alvo.client, nome: alvo.name, isAdmin, redesConectadas: redesConectadas(alvo) });
  } catch (e) {
    console.error('[virar-anuncio]', alvo.client, e.message);
    return res.status(200).json({ ok: false, mensagem: `O Meta recusou agora: ${e.message}. Nada foi gasto. Tente de novo mais tarde ou fale com a equipe.` });
  }
};
