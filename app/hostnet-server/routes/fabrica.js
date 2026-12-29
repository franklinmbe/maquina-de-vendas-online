const { resolveClient } = require('../lib/auth');
const { executar } = require('../lib/fabrica');

// 🏭 Fábrica de Conteúdo (ver lib/fabrica.js). action: hoje | negocio | outra |
// misturar | voltar | criada. Só mexe em texto; nunca publica nem cria mídia.
module.exports = async function handler(req, res) {
  const body = req.body || {};
  try {
    const client = await resolveClient({ identifier: body.identifier, password: body.password });
    if (!client) { res.status(401).json({ error: 'E-mail/telefone ou senha incorretos' }); return; }
    res.json(await executar(client, String(body.action || 'hoje'), body));
  } catch (error) {
    if (!error.status) console.error('[fabrica]', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Não consegui montar a ideia agora. Tente de novo em um minuto.' });
  }
};
