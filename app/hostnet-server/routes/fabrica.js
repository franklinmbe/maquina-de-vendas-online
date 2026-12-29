const { resolveClient } = require('../lib/auth');
const { executar, fotoDoProduto } = require('../lib/fabrica');

// 🏭 Fábrica de Conteúdo (ver lib/fabrica.js). action: hoje | negocio | outra |
// misturar | voltar | criada. Só mexe em texto; nunca publica nem cria mídia.
async function handler(req, res) {
  const body = req.body || {};
  try {
    const client = await resolveClient({ identifier: body.identifier, password: body.password });
    if (!client) { res.status(401).json({ error: 'E-mail/telefone ou senha incorretos' }); return; }
    res.json(await executar(client, String(body.action || 'hoje'), body));
  } catch (error) {
    if (!error.status) console.error('[fabrica]', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Não consegui montar a ideia agora. Tente de novo em um minuto.' });
  }
}

// Foto de um produto da nossa loja (a mesma que já é pública no site).
async function foto(req, res) {
  try {
    const f = await fotoDoProduto(req.params.id, req.params.n);
    if (!f) { res.status(404).end(); return; }
    res.set('Cache-Control', 'public, max-age=3600').type(f.tipo).send(f.buffer);
  } catch (error) {
    console.error('[fabrica] foto:', error.message);
    res.status(502).end();
  }
}

module.exports = { handler, foto };
