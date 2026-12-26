const fs = require('fs');
const path = require('path');
const { loadUsers, findUser, verifyPassword } = require('../lib/users');

// 🟠 Nossa loja na Shopee (Franklin, 26/12/2026). O botão laranja da tela inicial mostra os produtos
// (GET, público: só nome, preço, foto e link) e o painel-shopee.html (POST, só admin) mostra o resto:
// custo, lucro, pendências e os números de pedidos/tráfego. A Shopee ainda não está ligada por API:
// os números são registrados no painel e ficam em $DATA_DIR/shopee.json.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const ARQ = path.join(DATA_DIR, 'shopee.json');
const LOJA = 'https://shopee.com.br/franklinmorais044';
const SHOP_ID = '929554422';
const FOTO = 'https://wedrop-products-images.nyc3.cdn.digitaloceanspaces.com/';
// [id do item na Shopee, sku, nome, custo WeDrop, preço, foto, pendência]
const PRODUTOS = [
  ['58276389871', 'TRC8401', 'Bacia retrátil de silicone', 20.99, 50.70, 'nh354dqaya-xl.jpg', 'Falta foto: a Shopee pede pelo menos 2 para dar o tráfego de item novo'],
  ['58226372222', 'AR0559', 'Chaleira elétrica inox 2 L 127V', 33.99, 69.28, '9aysm9x4g04-xl.jpg', ''],
  ['58276391101', 'AR0560', 'Chaleira elétrica inox 2 L 220V', 33.99, 69.28, 'rp0akyxmft-xl.jpg', ''],
  ['22599906813', 'N1005.C01', 'Coqueteleira Boston inox 820 ml', 17.99, 46.43, 'ey5s7kp9a2i-xl.jpg', ''],
  ['58276391192', 'PL001.U02', 'Balança digital de cozinha 10 kg', 10.99, 36.43, 'p56w2m2s2h-xl.jpg', 'Melhorar foto: 4 de 5 itens da Shopee cumpridos'],
  ['23099913214', 'CO9115676', 'Cafeteira francesa 300 ml', 14.39, 41.28, '4l5jwwx7eq-xl.jpg', ''],
  ['58226372384', 'V1066.U12', 'Pote de vidro retangular 640 ml', 10.49, 35.71, 'vhtvqvatxf-xl.jpg', ''],
  ['23899934321', 'TRC0135', 'Garrafa caixa de leite 500 ml', 12.99, 39.28, '06fec6z2xpaj-xl.jpg', 'Sem o tráfego de item novo: ver no anúncio o que falta'],
  ['58276391377', 'V1134.U03', 'Pote de vidro quadrado 700 ml tampa inox', 8.99, 33.56, 'qr8bj1tej9f-xl.jpg', ''],
  ['58276391408', 'V1133.U03', 'Pote de vidro redondo 1,5 L tampa inox', 12.99, 39.28, 'yn9c6zwp4o-xl.jpg', ''],
];
const CAMPOS = ['pedidos', 'vendas', 'visitantes', 'impressoes', 'curtidas', 'seguidores'];
const CAMPOS_ITEM = ['vendidos', 'visitas', 'curtidas'];

// Mesma conta da calculadora: comissão + taxa fixa da Shopee, 4% de afiliado e 6% de imposto.
function lucro(custo, preco) {
  const [com, fixa] = preco < 80 ? [0.20, 4.5] : preco < 100 ? [0.14, 16] : preco < 200 ? [0.14, 20] : [0.14, 26];
  return Math.round((preco * (1 - com - 0.10) - fixa - custo) * 100) / 100;
}
const link = (id) => `https://shopee.com.br/product/${SHOP_ID}/${id}`;

function ler() {
  let txt;
  try { txt = fs.readFileSync(ARQ, 'utf8'); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    // Primeiro dia, conferido na Central do Vendedor e na WeDrop em 26/12/2026: tudo zerado.
    return { dias: { '2026-12-26': { pedidos: 0, vendas: 0, impressoes: 0 } }, itens: {} };
  }
  return JSON.parse(txt);
}
function gravar(d) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(ARQ + '.tmp', JSON.stringify(d)); fs.renameSync(ARQ + '.tmp', ARQ); }
// Campo vazio = "não sei", nunca vira zero.
function numeros(origem, campos) {
  const r = {};
  campos.forEach((c) => {
    const v = origem && origem[c];
    if (v === undefined || v === null || v === '') return;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && n < 1e9) r[c] = n;
  });
  return r;
}

function get(req, res) {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ loja: LOJA, produtos: PRODUTOS.map((p) => ({ nome: p[2], preco: p[4], foto: FOTO + p[5], link: link(p[0]) })) });
}

async function post(req, res) {
  const { identifier, password, action, numeros: num, itens } = req.body || {};
  let admin = !!process.env.APP_PASSPHRASE && password === process.env.APP_PASSPHRASE;
  if (!admin) {
    const user = findUser(await loadUsers(), identifier);
    if (!user || !verifyPassword(password, user.passwordHash)) { res.status(401).json({ error: 'E-mail/telefone ou senha incorretos' }); return; }
    admin = user.client === 'frank';
  }
  if (!admin) { res.status(403).json({ error: 'Essa página é só pra administração.' }); return; }

  const d = ler();
  if (action === 'salvar') {
    const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
    const n = numeros(num, CAMPOS);
    if (Object.keys(n).length) d.dias[hoje] = Object.assign({}, d.dias[hoje], n);
    PRODUTOS.forEach((p) => {
      const i = numeros(itens && itens[p[0]], CAMPOS_ITEM);
      if (Object.keys(i).length) d.itens[p[0]] = Object.assign({}, d.itens[p[0]], i);
    });
    gravar(d);
  }
  res.set('Cache-Control', 'no-store');
  res.json({
    loja: LOJA,
    dias: Object.keys(d.dias).sort().map((k) => Object.assign({ dia: k }, d.dias[k])),
    produtos: PRODUTOS.map((p) => ({ id: p[0], sku: p[1], nome: p[2], custo: p[3], preco: p[4], foto: FOTO + p[5], pendencia: p[6], lucro: lucro(p[3], p[4]), link: link(p[0]), numeros: d.itens[p[0]] || {} })),
  });
}

module.exports = { get, post };
