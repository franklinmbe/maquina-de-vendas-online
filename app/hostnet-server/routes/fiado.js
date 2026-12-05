const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadUsers, findUser, verifyPassword } = require('../lib/users');

// Caderno de fiado da loja física (Franklin, 04/12/2026): quem comprou fiado,
// o que levou, quanto deve e as datas combinadas de pagamento (parcelas).
// Datas e valores das parcelas podem ser alterados; ao receber, anota o valor
// que a pessoa pagou de fato (pode ser menos ou mais que o combinado).
// Só admin (Franklin). Ações: listar | salvar (cria ou atualiza) | apagar.

function arquivo() {
  const dir = process.env.DATA_DIR;
  if (!dir) throw new Error('DATA_DIR não configurado');
  return path.join(dir, 'fiado.json');
}
function ler() {
  try { return JSON.parse(fs.readFileSync(arquivo(), 'utf8')); } catch (e) { return { contas: [] }; }
}
function gravar(db) {
  const f = arquivo();
  fs.writeFileSync(f + '.tmp', JSON.stringify(db, null, 1));
  fs.renameSync(f + '.tmp', f);
}
const txt = (v, n = 200) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const num = (v) => { const n = Number(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };
const dia = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
const id = () => crypto.randomBytes(5).toString('hex');

function limpar(c, antiga) {
  const itens = (Array.isArray(c.itens) ? c.itens : []).slice(0, 30)
    .map((i) => ({ produto: txt(i.produto, 120), valor: num(i.valor) }))
    .filter((i) => i.produto);
  const parcelas = (Array.isArray(c.parcelas) ? c.parcelas : []).slice(0, 60).map((p) => ({
    id: txt(p.id, 20) || id(),
    venc: dia(p.venc),
    valor: num(p.valor),
    pago: p.pago === '' || p.pago == null ? null : num(p.pago),
    pagoEm: p.pago === '' || p.pago == null ? '' : dia(p.pagoEm) || new Date().toISOString().slice(0, 10),
  }));
  return {
    id: (antiga && antiga.id) || id(),
    data: dia(c.data) || new Date().toISOString().slice(0, 10),
    cliente: txt(c.cliente, 100),
    local: txt(c.local, 100),
    telefone: txt(c.telefone, 20),
    itens,
    total: Math.round(itens.reduce((s, i) => s + i.valor, 0) * 100) / 100,
    parcelas,
    obs: txt(c.obs, 300),
    criadoEm: (antiga && antiga.criadoEm) || new Date().toISOString(),
    atualizadoEm: new Date().toISOString(),
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const { passphrase, identifier, password, acao } = req.body || {};
  const master = process.env.APP_PASSPHRASE;
  let isAdmin = !!master && (passphrase === master || password === master);
  if (!isAdmin && identifier && password) {
    const users = await loadUsers();
    const user = findUser(users, identifier);
    isAdmin = !!user && user.client === 'frank' && verifyPassword(password, user.passwordHash);
  }
  if (!isAdmin) { res.status(401).json({ error: 'Acesso só do administrador' }); return; }

  const db = ler();
  if (acao === 'salvar') {
    const c = req.body.conta || {};
    const antiga = c.id ? db.contas.find((x) => x.id === c.id) : null;
    const nova = limpar(c, antiga);
    if (!nova.cliente) { res.status(400).json({ error: 'Coloque o nome de quem comprou' }); return; }
    if (!nova.itens.length) { res.status(400).json({ error: 'Coloque pelo menos um produto' }); return; }
    if (antiga) db.contas[db.contas.indexOf(antiga)] = nova; else db.contas.push(nova);
    gravar(db);
    res.status(200).json({ ok: true, conta: nova });
    return;
  }
  if (acao === 'apagar') {
    const antes = db.contas.length;
    db.contas = db.contas.filter((x) => x.id !== req.body.id);
    if (db.contas.length === antes) { res.status(404).json({ error: 'Não encontrado' }); return; }
    gravar(db);
    res.status(200).json({ ok: true });
    return;
  }
  res.status(200).json({ ok: true, contas: db.contas });
};
