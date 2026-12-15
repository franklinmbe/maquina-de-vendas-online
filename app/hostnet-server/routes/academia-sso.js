// Ponte com o app da Academia VIP Saúde (Franklin, 2026-12-15).
// O aluno do plano de R$ 49,90 ("afiliado") é liberado só no app da academia;
// o servidor da academia chama esta rota (com a chave ACADEMIA_SSO_SECRET,
// nunca o navegador) e recebe uma chave de 12 h pra abrir as ferramentas da
// Máquina de Vendas (Cut Studio, Estúdio de Imagem...) já logado.
//   POST { codigo, nome, tel }           → cria/atualiza a conta e devolve { identifier, password }
//   POST { codigo, revogar: true }       → tranca a conta (aluno saiu do plano)
// Plano afiliado-academia = metade do Iniciante (ver lib/plan-limits.js,
// media-quota.js, post-quota.js, call-limit.js).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { hashPassword, loadUsers, saveUsers, signSso } = require('../lib/users');

const PLAN = 'afiliado-academia';

// A chave fica em DATA_DIR/academia-sso-secret (mesmo servidor da academia,
// que guarda a mesma chave em /opt/academia/data/mvo-sso-secret).
function sharedSecret() {
  if (process.env.ACADEMIA_SSO_SECRET) return process.env.ACADEMIA_SSO_SECRET;
  try { return fs.readFileSync(path.join(process.env.DATA_DIR || '/data', 'academia-sso-secret'), 'utf8').trim(); } catch { return ''; }
}

function secretOk(req) {
  const want = sharedSecret();
  const got = String(req.headers['x-academia-secret'] || '');
  if (want.length < 24 || got.length !== want.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!secretOk(req)) return res.status(401).json({ error: 'Chave da academia inválida' });

  const codigo = String((req.body || {}).codigo || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32);
  if (!codigo) return res.status(400).json({ error: 'Falta o código do aluno' });
  const client = `academia-${codigo}`;
  const identifier = `aluno-${codigo}@academiavipsaude.com.br`;

  const users = await loadUsers();
  let user = users.find((u) => u.client === client);

  if (req.body.revogar) {
    if (user) {
      user.plan = 'academia-sem-plano';
      user.passwordHash = hashPassword(crypto.randomBytes(24).toString('hex')); // chaves antigas param de valer
      await saveUsers(users);
    }
    return res.json({ ok: true, revogado: true });
  }

  const nome = String(req.body.nome || '').trim().slice(0, 80) || 'Aluno da Academia VIP Saúde';
  if (!user) {
    user = {
      name: nome,
      identifier,
      client,
      plan: PLAN,
      passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
      origem: 'academia-vip-saude',
      createdAt: new Date().toISOString(),
    };
    users.push(user);
  }
  user.name = nome;
  user.plan = PLAN;
  user.origem = 'academia-vip-saude';
  if (req.body.tel) user.academiaTel = String(req.body.tel).replace(/\D/g, '').slice(0, 13);
  user.lastLogin = new Date().toISOString();
  user.loginCount = (user.loginCount || 0) + 1;
  await saveUsers(users);

  res.json({ ok: true, client, identifier, password: signSso(client, user.passwordHash) });
};
