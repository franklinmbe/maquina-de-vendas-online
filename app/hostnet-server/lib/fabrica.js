const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadUsers } = require('./users');
const { buildUserPanel } = require('./painel-usuario');
const { generateJson } = require('./gemini');
const { summarizePanel } = require('./daily-tips');
const { promptRulesFor, sanitizeClientText, stripPrices } = require('./client-content-rules');

// 🏭 Fábrica de Conteúdo (Franklin, 2026-12-29): todo dia o app diz qual é a
// melhor publicidade do dia (banner, carrossel, vídeo ou vídeo em movimento) e
// traz a ideia pronta; a pessoa junta a ideia dela, e só depois toca em Criar.
// Aqui só existe TEXTO (centavos): imagem e vídeo são criados pelo /api/commit
// de sempre, com a cota/créditos e a aprovação de sempre. A ideia nasce quando
// a pessoa abre a tela, então quem não abre não gasta nada.

const FORMATOS = {
  banner: { nome: 'Banner', format: ['post'], creditos: 2, reais: 0.2 },
  carrossel: { nome: 'Carrossel', format: ['carrossel'], creditos: 8, reais: 0.8 },
  video: { nome: 'Vídeo narrado', format: ['reels'], creditos: 15, reais: 3 },
  movimento: { nome: 'Vídeo em movimento', format: ['reels'], creditos: 35, reais: 4.25 },
};
const LIMITE_DIA = { ideias: 6, misturas: 12 };
const LIMITE_DIA_ADMIN = { ideias: 40, misturas: 80 };
const MAX_IDEIAS = 90;

// O que cada conta vende, quando já sabemos. Quem não está aqui escreve uma vez
// na própria tela (campo "O que a sua empresa vende?").
const NEGOCIO_PADRAO = {
  frank: 'Máquina de Vendas Online (Franklin, Empreendedor Digital): agência de marketing com aplicativo próprio para pequenas empresas. Ecossistema: aplicativo que cria e publica banners e vídeos com IA nas redes sociais; gestão de tráfego pago (Meta, TikTok e Google); social media; criação de sites, lojas online e aplicativos; atendente de WhatsApp com IA; treinamento para criar aplicativos; marketplace com programa de afiliados.',
};
// O Franklin decide no dia sobre o que é o conteúdo (Franklin, 2026-12-29).
// Só a conta dele tem todas as linhas; as outras têm uma só, a da empresa.
const LINHAS = {
  agencia: { nome: 'Agência', sub: 'vender serviço' },
  loja: {
    nome: 'Loja',
    sub: 'vender produto',
    negocio: 'Loja online Máquina de Vendas Online (maquinadevendasonline.com.br): produtos nacionais e importados, de casa e ferramentas a esportes, beleza, eletrônicos e suplementos.',
    regras: [
      '- A ideia é sobre UM produto da lista abaixo, o melhor para hoje (época do ano, clima, utilidade). Devolva o número dele em "produtoId".',
      '- Se a lista tiver mais de um produto, escolha outros 3 bons para vender hoje, de categorias diferentes, em "maisProdutos", com o motivo em uma frase curta.',
      '- Use só o que está escrito na descrição do produto. Não invente função, medida, material, garantia nem prazo.',
      '- Mostre o uso no dia a dia ou uma dica útil. Pode citar uma vez que o produto está na nossa loja.',
      '- Suplemento e item de saúde: tom tranquilo, sem prometer resultado no corpo, cura ou diagnóstico.',
    ],
  },
  marketplace: {
    nome: 'Marketplace',
    sub: 'atrair afiliados',
    negocio: 'Marketplace da Máquina de Vendas Online: rede em que a pessoa vira afiliada e ganha comissão indicando os produtos da loja, e em que fornecedores e prestadores de serviço podem participar.',
    regras: ['- Fale com quem quer ser afiliado, fornecedor ou prestador de serviço. Nunca cite percentual nem valor de ganho, e nunca prometa renda.'],
  },
  academia: {
    nome: 'Academia',
    sub: 'VIP Saúde',
    negocio: 'Academia VIP Saúde, em Madureira, no Rio de Janeiro: academia aberta 24 horas, com aplicativo próprio que ajuda o aluno na postura e na execução dos exercícios e traz dicas de alimentação, nutrição e suplementação.',
    regras: [
      '- Assuntos: treino, postura e execução, motivação para começar, rotina, hidratação, alimentação, suplementação e o aplicativo da academia. Varie de um dia para o outro.',
      '- Dica de exercício só básica e segura, para iniciante; na dúvida, peça orientação ao professor.',
      '- NUNCA prometa resultado ou efeito no corpo (emagrecer, secar, ganhar massa, prazo, antes e depois), nem fale de doença, cura, remédio, hormônio ou "bomba".',
      '- Não escreva endereço nem detalhe do local (morro, comunidade, difícil acesso) e não invente aparelho, aula, professor ou aluno.',
      '- Em "suaParte", sugira algo rápido para filmar ou fotografar na academia.',
      '- A legenda inclui #academiavipsaude, com hashtags tranquilas (treino, academia, saúde).',
    ],
  },
};
const LOJA_API = 'https://maquinadevendasonline.com.br/wp-json/wc/store/v1/products?stock_status=instock&per_page=100&page=';
let vitrine = { em: 0, itens: [] };

const semHtml = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

// Produtos em estoque da loja (API pública do WooCommerce), guardados por 30 min.
async function produtosDaLoja() {
  if (vitrine.itens.length && Date.now() - vitrine.em < 30 * 60000) return vitrine.itens;
  const itens = [];
  for (let pagina = 1; pagina <= 10; pagina += 1) {
    const r = await fetch(LOJA_API + pagina, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`loja respondeu ${r.status}`);
    const lista = await r.json();
    for (const p of lista) {
      const fotos = (p.images || []).map((i) => i.src).filter(Boolean).slice(0, 3);
      if (p.is_in_stock && fotos.length) itens.push({ id: p.id, nome: semHtml(p.name), categoria: (p.categories || []).map((c) => semHtml(c.name)).join(', '), descricao: semHtml(p.short_description || p.description).slice(0, 700), fotos });
    }
    if (lista.length < 100) break;
  }
  if (!itens.length) throw new Error('loja sem produtos');
  vitrine = { em: Date.now(), itens };
  return itens;
}

function sortear(lista, n) {
  const l = lista.slice();
  for (let i = l.length - 1; i > 0; i -= 1) { const j = crypto.randomInt(i + 1); [l[i], l[j]] = [l[j], l[i]]; }
  return l.slice(0, n);
}

// A foto do produto passa por aqui porque o navegador não consegue baixar
// direto do site da loja. Só entrega foto de produto da própria loja.
async function fotoDoProduto(id, n) {
  const p = (await produtosDaLoja()).find((x) => x.id === Number(id));
  const url = p && p.fotos[Number(n) || 0];
  if (!url) return null;
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const tipo = r.headers.get('content-type') || '';
  if (!r.ok || !/^image\/(jpeg|png|webp)/.test(tipo)) return null;
  return { tipo, buffer: Buffer.from(await r.arrayBuffer()) };
}

// O aluno da Academia VIP Saúde fala da academia ou de produto da loja, que ele vende como afiliado (Franklin, 2026-12-29).
const linhasDe = (client) => (client === 'frank' ? Object.keys(LINHAS) : /^academia-/.test(client) ? ['academia', 'loja'] : ['agencia']);
const linhaDe = (client, body) => { const l = linhasDe(client); return l.includes(body.linha) ? body.linha : l[0]; };
const linhaDaIdeia = (i) => i.linha || 'agencia';
const negocioDaLinha = (client, dados, linha) => LINHAS[linha].negocio || negocioDe(client, dados);

const NEGOCIO_RJINOX = 'RJ Inox: fábrica de móveis e equipamentos em aço inox para cozinha industrial, no Rio de Janeiro.';

function hoje() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

function arquivo(client) {
  const dir = process.env.DATA_DIR;
  if (!dir) throw new Error('DATA_DIR não configurado');
  const nome = String(client).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!nome) throw new Error('Conta inválida');
  return path.join(dir, 'fabrica', `${nome}.json`);
}

function ler(client) {
  try {
    const d = JSON.parse(fs.readFileSync(arquivo(client), 'utf-8'));
    return { negocio: '', ideias: [], uso: {}, ...d };
  } catch (error) {
    if (error.code === 'ENOENT') return { negocio: '', ideias: [], uso: {} };
    throw error; // arquivo ilegível: não sobrescrever o histórico da pessoa
  }
}

function gravar(client, dados) {
  const f = arquivo(client);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(dados, null, 2));
  fs.renameSync(tmp, f);
}

function negocioDe(client, dados) {
  if (dados.negocio) return dados.negocio;
  if (NEGOCIO_PADRAO[client]) return NEGOCIO_PADRAO[client];
  if (/^academia-/.test(client)) return LINHAS.academia.negocio;
  return String(client).endsWith('-rjinox') ? NEGOCIO_RJINOX : '';
}

function gastar(client, dados, tipo) {
  const dia = hoje();
  if (dados.uso.dia !== dia) dados.uso = { dia, ideias: 0, misturas: 0 };
  const max = (client === 'frank' ? LIMITE_DIA_ADMIN : LIMITE_DIA)[tipo];
  if (dados.uso[tipo] >= max) {
    const e = new Error(tipo === 'ideias' ? 'Você já pediu várias ideias hoje. Amanhã tem ideia nova.' : 'Você já ajustou bastante hoje. Amanhã libera de novo.');
    e.status = 429;
    throw e;
  }
  dados.uso[tipo] += 1;
}

const REGRAS = [
  'Regras:',
  '- Português do Brasil simples e direto, para leigo.',
  '- É conteúdo orgânico: ensina, conta ou mostra algo útil. Sem cara de propaganda, sem telefone, sem "chame no WhatsApp", sem frete grátis.',
  '- NUNCA invente número, resultado, depoimento, cliente ou caso real. Não prometa resultado.',
  '- Nunca escreva preço.',
  '- "legenda" termina com 4 a 6 hashtags.',
];

const ESQUEMA = `Responda SOMENTE em JSON: {"formato":"banner"|"carrossel"|"video"|"movimento","titulo":string (até 70 letras),"porque":string (1 ou 2 frases: por que este formato e este assunto hoje),"abertura":string (a primeira frase, que prende a atenção),"cenas":[string] (o que aparece: banner 1 item; carrossel exatamente 4 itens, um por imagem, com o texto escrito em cada uma; video e movimento 3 a 5 itens),"texto":string (video e movimento: a narração inteira, 50 a 80 palavras; banner e carrossel: o texto que vai na arte),"legenda":string,"produtoId":number (só quando houver lista de produtos),"maisProdutos":[{"produtoId":number,"motivo":string}] (só quando houver lista de produtos),"suaParte":string (uma pergunta ou sugestão curta do que a própria pessoa pode acrescentar de real: um caso, uma foto, uma opinião)}`;

function limparIdeia(client, raw) {
  const t = (v, max) => stripPrices(sanitizeClientText(client, String(v == null ? '' : v)) || '').trim().slice(0, max);
  const ideia = {
    formato: FORMATOS[raw && raw.formato] ? raw.formato : 'banner',
    titulo: t(raw && raw.titulo, 120),
    porque: t(raw && raw.porque, 500),
    abertura: t(raw && raw.abertura, 300),
    cenas: (Array.isArray(raw && raw.cenas) ? raw.cenas : []).map((c) => t(c, 400)).filter(Boolean).slice(0, 5),
    texto: t(raw && raw.texto, 1200),
    legenda: t(raw && raw.legenda, 1500),
    suaParte: t(raw && raw.suaParte, 300),
  };
  if (ideia.formato === 'carrossel') ideia.cenas = ideia.cenas.slice(0, 4);
  if (!ideia.titulo || !ideia.texto) throw new Error('A ideia veio incompleta. Tente de novo.');
  return ideia;
}

async function contexto(client) {
  try {
    const user = (await loadUsers()).find((u) => u.client === client);
    return user ? summarizePanel(await buildUserPanel(user)) : '';
  } catch {
    return ''; // sem os números das redes a ideia sai do mesmo jeito
  }
}

async function novaIdeia(client, dados, { linha = 'agencia', formato, produtoId } = {}) {
  const agora = new Date();
  const extenso = agora.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const daLinha = dados.ideias.filter((i) => linhaDaIdeia(i) === linha);
  const recentes = daLinha.slice(0, 20).map((i) => `- ${i.dia} | ${i.formato} | ${i.titulo} | ${i.pasta || (i.criacoes || []).length ? 'criou' : i.status === 'descartada' ? 'não gostou' : 'só viu'}${i.minha ? ` | a pessoa acrescentou: ${i.minha.slice(0, 160)}` : ''}`);
  let produtos = [];
  if (linha === 'loja') {
    const todos = await produtosDaLoja();
    const escolhido = produtoId && todos.find((p) => p.id === Number(produtoId));
    const usados = new Set(daLinha.slice(0, 40).map((i) => i.produto && i.produto.id));
    const livres = todos.filter((p) => !usados.has(p.id));
    produtos = escolhido ? [escolhido] : sortear(livres.length ? livres : todos, 40);
  }
  const numeros = await contexto(client);
  const prompt = [
    'Você é o diretor de criação de uma agência de marketing. Escolha a MELHOR publicidade para esta empresa postar HOJE e escreva a ideia pronta.',
    `Hoje é ${extenso} (Rio de Janeiro). Use data comemorativa só se ela for hoje ou nos próximos 3 dias e combinar com o negócio.`,
    `Empresa: ${negocioDaLinha(client, dados, linha)}`,
    produtos.length ? `Produtos da loja:\n${produtos.map((p) => `[${p.id}] ${p.nome} (${p.categoria}): ${p.descricao.slice(0, produtos.length === 1 ? 700 : 260)}`).join('\n')}` : '',
    numeros ? `Números reais das redes (use só estes; se não houver dado de resultado, não diga que algo "deu mais resultado"):\n${numeros}` : 'Sem números das redes: não cite resultado.',
    recentes.length ? `Ideias dos últimos dias. Não repita assunto; aprenda com o que a pessoa criou, acrescentou ou não gostou; varie o formato:\n${recentes.join('\n')}` : 'É a primeira ideia desta empresa.',
    'Formatos: "banner" (1 imagem), "carrossel" (4 imagens que ensinam algo passo a passo), "video" (vídeo curto narrado), "movimento" (vídeo com abertura em movimento; é o mais caro, use no máximo 1 vez por semana).',
    FORMATOS[formato] ? `A pessoa pediu: use o formato "${formato}".` : '',
    ...REGRAS,
    ...(LINHAS[linha].regras || []),
    ...promptRulesFor(client),
    ESQUEMA,
  ].join('\n');
  const raw = await generateJson(prompt);
  const ideia = limparIdeia(client, FORMATOS[formato] ? { ...raw, formato } : raw);
  let produto;
  if (linha === 'loja') {
    const p = produtos.length === 1 ? produtos[0] : produtos.find((x) => x.id === Number(raw.produtoId));
    if (!p) throw new Error('a IA não disse qual produto da loja');
    produto = { id: p.id, nome: p.nome, descricao: p.descricao, fotos: p.fotos.length };
    // Dicas de produtos para vender no dia: só produto que existe na lista.
    if (produtos.length > 1) {
      const vistos = new Set([p.id]);
      const dicas = (Array.isArray(raw.maisProdutos) ? raw.maisProdutos : []).map((d) => {
        const x = d && produtos.find((y) => y.id === Number(d.produtoId));
        if (!x || vistos.has(x.id)) return null;
        vistos.add(x.id);
        return { id: x.id, nome: x.nome, motivo: stripPrices(String(d.motivo || '')).slice(0, 200) };
      }).filter(Boolean).slice(0, 3);
      dados.dicasLoja = { dia: hoje(), itens: [{ id: p.id, nome: p.nome, motivo: ideia.porque }, ...dicas] };
    }
  }
  return { id: crypto.randomBytes(6).toString('hex'), dia: hoje(), linha, ...(produto ? { produto } : {}), status: 'nova', versoes: [], criacoes: [], ...ideia };
}

// Texto do pedido que vai pro /api/commit (mesmo caminho do Cut Studio Pro).
function montarPedido(i) {
  const cenas = i.cenas.map((c, n) => `${n + 1}. ${c}`).join('\n');
  const produto = i.produto ? `Produto: ${i.produto.nome}. As fotos anexadas são dele: use-as, e o produto continua exatamente igual, sem mudar formato, cor nem letras.\n` : '';
  const base = `${produto}Assunto: ${i.titulo}.\nFrase de abertura: "${i.abertura}"\nO que aparece:\n${cenas}\n`;
  const fim = `Use esta legenda como base, com hashtags, diferente em cada rede: ${i.legenda}`;
  if (i.formato === 'banner') return `Crie exatamente 1 banner, sem vídeo.\n${base}Texto da arte: ${i.texto}\n${fim}`;
  if (i.formato === 'carrossel') return `Crie um carrossel de exatamente ${i.cenas.length} banners, sem vídeo: um banner para cada item da lista, na ordem, todos com o mesmo estilo visual.\n${base}${fim}`;
  if (i.formato === 'video') return `Crie 1 vídeo novo narrado, sem banner separado.\n${base}${fim}`;
  return `Movimento do vídeo: ${i.cenas[0] || i.abertura}\nCrie 1 vídeo em movimento, sem banner separado.\n${base}${fim}`;
}

function paraTela(client, dados, linha) {
  const negocio = negocioDe(client, dados);
  const ideias = dados.ideias.map((i) => {
    const f = FORMATOS[i.formato];
    return { ...i, versoes: undefined, temAnterior: (i.versoes || []).length > 0, linhaNome: linhasDe(client).length > 1 ? LINHAS[linhaDaIdeia(i)].nome : undefined, formatoNome: f.nome, format: f.format, creditos: f.creditos, reais: client === 'frank' ? f.reais : undefined, pedido: montarPedido(i) };
  });
  const atual = ideias.find((i) => i.dia === hoje() && i.status !== 'descartada' && linhaDaIdeia(i) === linha) || null;
  const escolhas = linhasDe(client).length > 1 ? {
    linha,
    linhas: linhasDe(client).map((id) => ({ id, nome: LINHAS[id].nome, sub: LINHAS[id].sub })),
    dicasLoja: linha === 'loja' && dados.dicasLoja && dados.dicasLoja.dia === hoje() ? dados.dicasLoja.itens : [],
    produtos: linha === 'loja' ? vitrine.itens.map((p) => ({ id: p.id, nome: p.nome })) : [],
  } : {};
  const formatos = Object.entries(FORMATOS).map(([id, f]) => ({ id, creditos: f.creditos, reais: client === 'frank' ? f.reais : undefined }));
  return { client, negocio, formatos, ...escolhas, precisaNegocio: !negocio, hoje: atual, anteriores: ideias.filter((i) => !atual || i.id !== atual.id).slice(0, 14) };
}

// Uma operação por vez por conta: dois toques seguidos não geram duas ideias
// nem gravam uma por cima da outra.
const filas = new Map();
function naFila(client, fn) {
  const p = (filas.get(client) || Promise.resolve()).catch(() => {}).then(fn);
  filas.set(client, p);
  p.catch(() => {}).finally(() => { if (filas.get(client) === p) filas.delete(client); });
  return p;
}

function achar(dados, id) {
  const i = dados.ideias.find((x) => x.id === id);
  if (!i) { const e = new Error('Ideia não encontrada.'); e.status = 404; throw e; }
  return i;
}

const CAMPOS = ['formato', 'titulo', 'porque', 'abertura', 'cenas', 'texto', 'legenda', 'suaParte', 'minha'];
const foto = (i) => Object.fromEntries(CAMPOS.map((k) => [k, i[k]]));

const acoes = {
  async hoje(client, dados, body) {
    if (!negocioDe(client, dados)) return;
    const linha = linhaDe(client, body);
    if (linha === 'loja') await produtosDaLoja();
    if (dados.ideias.some((i) => i.dia === hoje() && i.status !== 'descartada' && linhaDaIdeia(i) === linha)) return;
    // A tela mostra os formatos primeiro; a ideia só nasce depois da escolha.
    if (body.esperar) return;
    gastar(client, dados, 'ideias');
    dados.ideias.unshift(await novaIdeia(client, dados, { linha }));
  },
  async negocio(client, dados, body) {
    const texto = String(body.negocio || '').trim().slice(0, 800);
    if (texto.length < 8) { const e = new Error('Conte em uma frase o que a sua empresa vende.'); e.status = 400; throw e; }
    dados.negocio = texto;
  },
  async outra(client, dados, body) {
    // Toque num formato (Franklin, 29/12/2026): se ele já tem ideia hoje, ela volta
    // para a frente sem gastar; se não tem, nasce uma e as dos outros formatos ficam.
    if (body.reaproveitar && FORMATOS[body.formato]) {
      const linha = linhaDe(client, body);
      const n = dados.ideias.findIndex((i) => i.dia === hoje() && i.status !== 'descartada' && linhaDaIdeia(i) === linha && i.formato === body.formato && (!body.produtoId || (i.produto && i.produto.id === Number(body.produtoId))));
      if (n >= 0) { dados.ideias.unshift(...dados.ideias.splice(n, 1)); return; }
    }
    gastar(client, dados, 'ideias');
    const nova = await novaIdeia(client, dados, { linha: linhaDe(client, body), formato: body.formato, produtoId: body.produtoId });
    const atual = body.id && dados.ideias.find((i) => i.id === body.id);
    if (atual && !atual.pasta && !body.reaproveitar) atual.status = 'descartada';
    dados.ideias.unshift(nova);
  },
  async misturar(client, dados, body) {
    const i = achar(dados, body.id);
    const minha = String(body.minha || '').trim().slice(0, 1500);
    if (!minha) { const e = new Error('Escreva ou fale a sua ideia primeiro.'); e.status = 400; throw e; }
    gastar(client, dados, 'misturas');
    const raw = await generateJson([
      'Você é o diretor de criação de uma agência. Junte a ideia atual com a ideia da pessoa e devolva UMA ideia nova, melhor que as duas. O que a pessoa escreveu manda: mantenha os fatos, a opinião e o jeito de falar dela, e troque o formato se ela pedir.',
      `Empresa: ${negocioDaLinha(client, dados, linhaDaIdeia(i))}`,
      i.produto ? `O produto continua sendo este, use só estes fatos sobre ele: ${i.produto.nome}. ${i.produto.descricao}` : '',
      `Ideia atual: ${JSON.stringify(foto(i))}`,
      `Ideia da pessoa: """${minha}"""`,
      ...REGRAS,
      ...(['marketplace', 'academia'].includes(linhaDaIdeia(i)) ? LINHAS[linhaDaIdeia(i)].regras : []),
      i.produto ? '- Suplemento e item de saúde: sem prometer resultado no corpo, cura ou diagnóstico.' : '',
      ...promptRulesFor(client),
      'Em "porque", explique em uma frase como as duas ideias foram juntadas.',
      ESQUEMA,
    ].join('\n'));
    const nova = limparIdeia(client, raw);
    i.versoes = [foto(i), ...(i.versoes || [])].slice(0, 10);
    Object.assign(i, nova, { minha });
    if (i.pasta) { i.criacoes = [i.pasta, ...(i.criacoes || [])]; delete i.pasta; }
    i.status = 'nova';
  },
  async voltar(client, dados, body) {
    const i = achar(dados, body.id);
    const antes = (i.versoes || []).shift();
    if (antes) Object.assign(i, antes, { minha: antes.minha || '' });
  },
  async criada(client, dados, body) {
    const pasta = String(body.pasta || '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!pasta) { const e = new Error('Pasta do pedido não informada.'); e.status = 400; throw e; }
    const i = achar(dados, body.id);
    i.pasta = pasta;
    i.status = 'criada';
    i.tiktok = client === 'frank' && body.tiktok === true;
  },
};

function executar(client, action, body) {
  const fn = Object.prototype.hasOwnProperty.call(acoes, action) ? acoes[action] : null;
  if (!fn) { const e = new Error('Ação desconhecida.'); e.status = 400; return Promise.reject(e); }
  return naFila(client, async () => {
    const dados = ler(client);
    await fn(client, dados, body);
    dados.ideias = dados.ideias.slice(0, MAX_IDEIAS);
    gravar(client, dados);
    return paraTela(client, dados, linhaDe(client, body));
  });
}

module.exports = { executar, fotoDoProduto };
