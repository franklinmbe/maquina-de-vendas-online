const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 🔥 Produtos virais (Franklin, 25/12/2026): os 20 mais vendidos de cada marketplace/categoria,
// do jeito do MarketPro, mas sem crédito. O servidor não consegue ler as listas sozinho (Mercado Livre
// e Amazon bloqueiam robô), então a coleta é feita pelo Chrome do Franklin (Claude) e gravada aqui.
//   GET  /api/virais            → a última coleta de cada marketplace/categoria (dados públicos de mercado)
//   POST /api/virais {token, marketplace, categorias:{id:{c, i:[...]}}} → grava uma coleta
// O token de gravação fica só no servidor ($DATA_DIR/virais-token.txt) e só serve para isto.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const ARQ = path.join(DATA_DIR, 'virais.json');
const TOKEN_ARQ = path.join(DATA_DIR, 'virais-token.txt');

function ler() { try { return JSON.parse(fs.readFileSync(ARQ, 'utf8')); } catch (e) { return { marketplaces: {} }; } }
function token() {
  try { const t = fs.readFileSync(TOKEN_ARQ, 'utf8').trim(); if (t) return t; } catch (e) { /* cria abaixo */ }
  const t = crypto.randomBytes(18).toString('hex');
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(TOKEN_ARQ, t, { mode: 0o600 }); } catch (e) { console.error('[virais] token:', e.message); }
  return t;
}
try { token(); } catch (e) { /* não derruba o servidor */ }

function get(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json(ler());
}

function post(req, res) {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};
  const ok = typeof body.token === 'string' && body.token.length === token().length &&
    crypto.timingSafeEqual(Buffer.from(body.token), Buffer.from(token()));
  if (!ok) { res.status(401).json({ error: 'Token inválido' }); return; }
  const mp = String(body.marketplace || '').replace(/[^a-z0-9-]/gi, '').slice(0, 30);
  const cats = body.categorias && typeof body.categorias === 'object' ? body.categorias : null;
  if (!mp || !cats) { res.status(400).json({ error: 'marketplace e categorias são obrigatórios' }); return; }
  const limpo = {};
  Object.keys(cats).slice(0, 40).forEach((id) => {
    const c = cats[id] || {};
    const itens = (Array.isArray(c.i) ? c.i : []).slice(0, 20).map((x) => (Array.isArray(x) ? x.slice(0, 6).map((v) => (typeof v === 'number' ? v : String(v == null ? '' : v).slice(0, 300))) : null)).filter(Boolean);
    if (itens.length) limpo[String(id).slice(0, 30)] = { c: String(c.c || id).slice(0, 60), t: new Date().toISOString(), i: itens };
  });
  const d = ler();
  d.marketplaces = d.marketplaces || {};
  d.marketplaces[mp] = { atualizado: new Date().toISOString(), categorias: Object.assign({}, (d.marketplaces[mp] || {}).categorias, limpo) };
  fs.writeFileSync(ARQ, JSON.stringify(d));
  res.json({ ok: true, marketplace: mp, categorias: Object.keys(limpo).length });
}

module.exports = { get, post };
