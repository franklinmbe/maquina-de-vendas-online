// Regras de conteúdo por cliente — hoje só a Rjinox (2026-09-21, Franklin):
// o conteúdo publicado é SÓ da empresa. Nenhum banner, foto, vídeo, legenda ou
// narração pode trazer o nome nem o telefone de um vendedor, nem mostrar um
// vendedor. O telefone e o nome continuam existindo no sistema (login, log de
// publicações, campanha de clique-para-WhatsApp) — só não podem aparecer pro
// público no conteúdo em si. Documentado em .claude/skills/rjinox-log/PROTOCOLO.md.
//
// 2026-09-22 (Franklin): segunda regra de marca — banner/imagem/vídeo gerado
// pra Rjinox só pode usar preto, cinza, vermelho e branco (identidade visual
// da marca). Só afeta o que a IA GERA (banner e o slide que vira o vídeo
// "slideshow narrado") — não dá pra "corrigir" cor numa foto/vídeo real que o
// cliente já mandou pronto, então essa regra é só instrução de prompt (como
// nome/telefone, camadas 1 e 2 abaixo; não tem uma camada 3 de sanitização
// pra cor porque não existe como "limpar" cor de uma imagem já gerada — só
// prevenção no prompt).
//
// 2026-09-22 (Franklin): terceira regra de marca — nenhum banner/legenda/
// narração pode citar o SITE da Rjinox. Motivo: a chamada à ação é sempre
// pro WhatsApp, nunca pro site. Diferente da regra de nome/telefone
// (vale pra "postagens e banners", ou seja, mídia real do cliente também),
// essa foi pedida só pra "banners" — então só entra nas camadas 1/2/3 que
// afetam o que a IA ESCREVE/GERA (planejador, prompt de banner, legenda/
// narração, e a verificação do banner pronto abaixo), NÃO na leitura de
// mídia real que o vendedor manda (findVendorIdentifiers/
// detectMediaText/scanUrlsForVendorIdentifiers, em media-text-detection.js,
// continuam sem checar site — não faz sentido barrar uma foto real só
// porque aparece um site nela por acaso).
//
// 2026-09-22 (Franklin, revisão da regra original): NOME sozinho (sem
// telefone) deixou de bloquear mídia — "se o banner vier já com o nome do
// vendedor, só nome sem telefone, pode postar só com o nome" e o mesmo vale
// "se já vier escrito na imagem selecionada pelo usuário". Ou seja: quando
// um nome aparece (banner gerado ou foto/vídeo real do cliente) mas SEM
// telefone junto, não é mais motivo pra descartar/regenerar — só bloqueia
// quando tem TELEFONE. Aplicado só na CAMADA DE BLOQUEIO (findVendorIdentifiers,
// que decide se uma mídia é barrada) — os exemplos do Franklin foram
// especificamente sobre mídia ("banner"/"imagem"), não sobre legenda/
// narração escrita do zero pela IA, então promptRulesFor/BANNER_SUFFIX_RJINOX
// (a IA continua instruída a não inventar nome à toa) e sanitizeClientText
// (continua limpando nome de legenda/narração) não mudaram — só o
// bloqueio de mídia por nome foi removido.
//
// Vale pras 4 contas de vendedor (eduardo-, jaqueline-, aline-, alessandra-
// rjinox). Três camadas, porque só instruir a IA não garante nada:
//  1. promptRulesFor  → linhas pro planejador (lib/gemini.js) já escrever certo;
//  2. applyClientContentRules → reforço fixo nos prompts de banner + limpeza
//     de legenda/narração depois do plano (não depende da IA obedecer);
//  3. sanitizeClientText → rede de proteção na legenda final, na hora de
//     publicar (lib/auto-publish.js).
// E lib/media-text-detection.js lê o texto das mídias (imagem/vídeo) e usa
// findVendorIdentifiers daqui pra barrar o que tiver nome/telefone.

// Telefones dos 4 vendedores (só dígitos, com DDD) — ver rjinox-log/PROTOCOLO.md.
// Serve pra rede de proteção por dígitos: pega o número mesmo escrito sem DDD
// ("99472-2099") ou com separadores esquisitos, comparando os 8 últimos dígitos.
const VENDOR_PHONES = ['21964377401', '21994722099', '21993073039', '21980316365'];
const VENDOR_LAST8 = new Set(VENDOR_PHONES.map((p) => p.slice(-8)));

// Nomes e apelidos dos vendedores. Comparação sem diferenciar maiúscula, e só
// como palavra inteira (letra colada não conta — "Alessandra" não casa dentro
// de outra palavra). "_", ".", dígitos e "@"/"#" separam, então "eduardo_rjinox"
// e "@dudu.rjinox" são pegos. Plural simples ("Dudus", "Jacks") também.
const LETTER = 'A-Za-zÀ-ÖØ-öø-ÿ';
const NAME_LONG = ['eduardo', 'dudu', 'jaqueline', 'jacqueline', 'aline', 'alessandra'];
const NAME_SHORT = ['edu', 'jaque', 'jack', 'ale', 'alê'];
const NAME_ALT = [...NAME_LONG, ...NAME_SHORT].join('|');
const NAME_RE = new RegExp(`(?<![${LETTER}])(?:${NAME_ALT})s?(?![${LETTER}])`, 'gi');

// Hashtag/@ que carrega um nome (ex: "#FaleComEduardo", "@dudu_rjinox",
// "#JackRjinox"): remove o token inteiro. Nomes longos valem em qualquer parte
// do token; os curtos só como palavra (pra não pegar "#sale", "#vale").
const HANDLE_RE = /[#@][^\s#@]+/g;
const NAME_LONG_INSIDE_RE = new RegExp(NAME_LONG.join('|'), 'i');
function handleCarriesName(token) {
  return NAME_LONG_INSIDE_RE.test(token) || new RegExp(`(?<![${LETTER}])(?:${NAME_SHORT.join('|')})s?(?![${LETTER}])`, 'i').test(token);
}

// Separador de telefone: espaço, ponto, hífen e os hifens unicode.
const SEP = '[\\s.\\-\\u2010-\\u2015]';
// Telefone brasileiro com DDD, em qualquer formatação: (21) 96437-7401,
// 21 9 6437 7401, 21964377401, +55 21 96437-7401, 021 96437-7401, fixo de 8
// dígitos. Exige DDD + 8 ou 9 dígitos, então não pega faixa de ano
// ("2024-2025"), preço ("R$ 1.234,56") nem CEP. Os lookbehinds impedem pegar
// só o pedaço final de um número maior, mas deixam passar "Tel.2198..." e
// "WhatsApp,2198...".
const PHONE_RE = new RegExp(
  `(?<!\\d)(?<!(?<!\\d)\\d{1,3}[.,])(?:\\+?55${SEP}?)?0?(?:\\(\\s*\\d{2}\\s*\\)|\\d{2})${SEP}?(?:9${SEP}?)?\\d{4}${SEP}?\\d{4}(?!\\d)`,
  'g'
);
// Rede por dígitos: qualquer sequência de dígitos/separadores cujos 8 últimos
// dígitos batam com um dos telefones dos vendedores (pega sem DDD).
const DIGIT_RUN_RE = new RegExp(`(?<!\\d)[+(]?\\d(?:[\\d\\s().\\-\\u2010-\\u2015]{6,}\\d)(?!\\d)`, 'g');

// Site/URL — qualquer domínio, não só um da Rjinox especificamente (mais
// simples e mais seguro que manter uma lista pra atualizar toda vez que a
// empresa mudar de domínio). Pega "www.rjinox.com.br", "rjinox.com.br",
// "https://...", "instagram.com/..." etc. — qualquer coisa com cara de
// site. Comparação sem diferenciar maiúscula.
const URL_RE = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:com\.br|com|net\.br|net|org\.br|org|shop|store|site|online|info|app)\b(?:\/\S*)?/gi;

function matchUrls(text) {
  return (String(text || '').match(URL_RE) || []).map((s) => s.trim());
}

function isVendorDigitRun(run) {
  const digits = run.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 14 && VENDOR_LAST8.has(digits.slice(-8));
}

function matchPhones(text) {
  const found = (text.match(PHONE_RE) || []).map((s) => s.trim());
  for (const run of text.match(DIGIT_RUN_RE) || []) {
    if (isVendorDigitRun(run)) found.push(run.trim());
  }
  // O mesmo número costuma ser pego pelas duas regras — conta uma vez só.
  const seen = new Set();
  return found.filter((s) => {
    const key = s.replace(/\D/g, '').slice(-8);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isRjinoxClient(client) {
  return /-rjinox$/.test(String(client || ''));
}

const INTRO_RE = new RegExp(
  `\\b(?:aqui\\s+[ée]|sou|meu\\s+nome\\s+[ée]|me\\s+chamo)\\s+(?:o\\s+|a\\s+)?(?:${NAME_ALT})s?(?![${LETTER}])[,.!:;]?\\s*`,
  'gi'
);
const WITH_NAME_RE = new RegExp(`\\bcom\\s+(?:o\\s+|a\\s+)?(?:${NAME_ALT})s?(?![${LETTER}])`, 'gi');

function scrub(text) {
  return String(text)
    // hashtags/@ com nome de vendedor: some o token inteiro
    .replace(HANDLE_RE, (token) => (handleCarriesName(token) ? '' : token))
    // "Aqui é a Jaqueline" / "Sou o Eduardo": some a apresentação inteira
    .replace(INTRO_RE, '')
    // "Fale com o Dudu" → "Fale com nosso time" (mantém a frase inteira)
    .replace(WITH_NAME_RE, 'com nosso time')
    // telefone (regex principal, depois a rede por dígitos)
    .replace(PHONE_RE, '')
    .replace(DIGIT_RUN_RE, (run) => (isVendorDigitRun(run) ? '' : run))
    // site/URL — a chamada à ação é sempre pro WhatsApp, nunca pro site
    .replace(URL_RE, '')
    // qualquer nome que sobrou
    .replace(NAME_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.!?;:])/g, '$1')
    .replace(/([,;:])\s*([.!?])/g, '$2')
    .replace(/[,;:]\s*,/g, ',')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

// Regra pra TODO cliente (Franklin, 2026-09-25): nenhum preço em nada que a
// IA escreve — postagem com preço é derrubada nas redes (Kleber: legenda com
// "a partir de R$ 49,99" teve que ser apagada à mão). Tira o valor e a
// expressão que o introduz ("a partir de", "por apenas", "por"...).
const MONEY = String.raw`(?:R\$\s*\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})?|\d{1,3}(?:\.\d{3})*,\d{2}\s*reais|\d+\s*reais)`;
const PRICE_RE = new RegExp(
  String.raw`(?:\s*(?:a\s+partir\s+de|por\s+apenas|por\s+s[óo]|por\s+somente|por\s+menos\s+de|apenas|somente|s[óo]|por|de|at[ée]|com)\s+)?${MONEY}`,
  'gi'
);

function stripPrices(text) {
  return String(text)
    .replace(PRICE_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.!?;:])/g, '$1')
    .replace(/([,;:])\s*([.!?])/g, '$2')
    .replace(/\(\s*\)/g, '')
    .trim();
}

// "Anexei 1 arquivo:" / "Anexei 3 arquivos:" — rótulo automático que o app
// põe no chat ao anexar mídia. Não é texto escrito pelo cliente.
function isAttachmentLabel(line) {
  return /^Anexei\s+(?:\d+|um|uma)\s+arquivos?:?$/i.test(String(line || '').trim());
}

// Limpa um texto (legenda, narração): preço pra todo cliente; na Rjinox
// também nome/telefone de vendedor e site/URL. Só mexe se achar algo.
function sanitizeClientText(client, text) {
  if (typeof text !== 'string' || !text) return text;
  let cleaned = stripPrices(text);
  if (isRjinoxClient(client)) cleaned = scrub(cleaned);
  if (cleaned !== text.trim()) {
    console.warn(`[client-content-rules] ${client}: removido preço/nome/telefone/site de um texto (${text.length} → ${cleaned.length} caracteres)`);
  }
  return cleaned;
}

// Acha nome/telefone de vendedor num texto lido de uma mídia (OCR de imagem,
// fala/texto de tela de vídeo). Não altera nada — quem chama decide o que fazer.
// Não checa site/URL de propósito — essa regra (ver comentário no topo do
// arquivo) só vale pro que a IA gera, não pra mídia real que o vendedor manda;
// findWebsiteUrl abaixo é a função separada usada só nessa verificação.
// `names` continua calculado (informativo), mas só TELEFONE entra em `found`
// desde 2026-09-22 (ver comentário no topo do arquivo) — nome sozinho não
// bloqueia mais mídia nenhuma.
function findVendorIdentifiers(text) {
  const t = String(text || '');
  const phones = matchPhones(t);
  const names = [
    ...(t.match(NAME_RE) || []),
    ...((t.match(HANDLE_RE) || []).filter(handleCarriesName)),
  ];
  return { phones, names, found: phones.length > 0 };
}

// Acha site/URL num texto — usado só na verificação do BANNER GERADO pela IA
// (ver checkGeneratedImage em media-text-detection.js), nunca em mídia real.
function findWebsiteUrl(text) {
  return matchUrls(text);
}

// Linhas de regra pro planejador de conteúdo (lib/gemini.js).
const NO_PRICE_RULES = [
  `REGRA FIXA PRA TODO CLIENTE (obrigatória, vale acima de qualquer pedido): NUNCA coloque preço/valor em nada — nem na legenda, nem nas legendas por rede, nem na narração, nem escrito em banner/imagem/vídeo gerado (nada de "R$", "a partir de", "por apenas", "reais"). Mesmo que a foto/vídeo do cliente mostre um preço, descreva o produto e o benefício sem o valor. Chamada à ação sem preço (ex: "Chame no WhatsApp e confira!").`,
  `REGRA FIXA PRA TODO CLIENTE: NUNCA invente número de telefone/WhatsApp, endereço, site ou @ — nem em banner, nem em legenda, nem em narração. A chamada à ação fica sem número (ex: "Peça seu orçamento pelo WhatsApp!"), a não ser que o número real apareça escrito no próprio pedido do cliente.`,
];

// Postagens nas redes da Academia VIP Saúde (Franklin, 2026-12-16: "postagens
// de massa, diariamente, pra alavancar as redes"). Vale quando o pedido marca a
// página/Instagram da academia (redes.json), seja quem for que postou.
const ACADEMIA_CAPTION_RULES = [
  `REGRAS DESTA POSTAGEM (vai pras redes da ACADEMIA VIP SAÚDE — obrigatórias):`,
  `- Descreva o que APARECE na foto/vídeo, na ordem em que acontece, contando a história do que está passando. Ex.: vídeo que mostra o salão e depois um suplemento → fale primeiro da academia (salão, aparelhos, ambiente, treino) e depois do suplemento.`,
  `- Se mostrar a academia (salão, aparelhos, alunos treinando): fale da Academia VIP Saúde, do ambiente, do treino e do cuidado com a saúde.`,
  `- Se aparecer produto/suplemento junto com a academia: fale da academia E diga que a academia também tem esse produto, dizendo QUAL é (nome/tipo do suplemento que aparece: whey, creatina, pré-treino, vitamina, etc.) e citando que ele está na nossa loja online.`,
  `- Se for SÓ o suplemento/produto: fale só do produto (o que é, pra que serve, benefício) e cite que tem na nossa loja online; não precisa falar do salão.`,
  `- Se for uma pessoa usando/tomando o suplemento (ex.: o próprio dono tomando antes do treino): conte essa cena — quem está usando, quando e pra quê — e o benefício do produto.`,
  `- Sempre que couber, cite o aplicativo da Academia VIP Saúde, que ajuda o aluno com a postura e a execução dos exercícios (educação física), e traz dicas de nutrição, de alimentação e de suplementação. Varie a frase de uma postagem pra outra.`,
  `- Use esse repertório (treino, postura, nutrição, alimentação, suplementação, saúde) com tom natural de post, sem cara de anúncio: nada de telefone, "chama no WhatsApp/direct", "compre", "frete grátis" nem preço.`,
  `- Nunca descreva algo que não aparece na foto/vídeo; se não der pra saber qual é o suplemento, diga só "suplemento" sem inventar marca.`,
  `- DESCRIÇÃO TRANQUILA (Franklin, 2026-12-22: o TikTok da academia foi banido por causa da descrição de suplemento, não pela foto do produto). Pode mostrar e citar o suplemento pelo nome (inclusive o Prohibido), mas fale dele de forma leve e informativa: rotina de treino, energia, foco, hidratação, alimentação equilibrada. NUNCA prometa resultado nem efeito no corpo ("emagrece", "seca", "queima gordura", "ganha massa rápido", "resultado garantido", "em X dias", antes e depois), NUNCA fale de doença, cura, tratamento, remédio, hormônio, anabolizante, "bomba", "proibidão", "efeito forte" nem use palavra que pareça droga ou risco, e NUNCA diga que substitui refeição ou dispensa médico/nutricionista.`,
  `- MODELO QUE FUNCIONA (é o jeito dos anúncios da própria 3VS, que ficam no ar há meses): fale de FATOS do rótulo — o sabor, o tamanho do pote, quantas doses, o que tem em cada dose (ex.: "cada dose de 15 g traz creatina, L-arginina e beta-alanina; 24 doses no pote de 360 g") — e da rotina (antes do treino, foco, disposição). Só use número/ingrediente se aparecer na foto/vídeo ou no pedido; senão fale só do sabor e da rotina. Textos com promessa ("queima gordura", "protege o coração", "shape dos sonhos", "vasodilatação", "aguenta mais carga") são os que saem do ar.`,
  `- Termine com 4 a 6 hashtags, incluindo #academiavipsaude. Hashtags também tranquilas (treino, academia, saúde, Madureira), nada de #emagrecer, #secar, #anabolizante ou parecidas.`,
];

function isAcademiaPedido(redes) {
  return Array.isArray(redes) && redes.some((r) => /academia/i.test(String((r && (r.name || r.label || r.username)) || '')));
}

function promptRulesFor(client) {
  if (!isRjinoxClient(client)) return NO_PRICE_RULES;
  return [
    ...NO_PRICE_RULES,
    `REGRAS FIXAS DESTE CLIENTE (Rjinox — obrigatórias, valem acima de qualquer pedido):`,
    `- O conteúdo é SÓ da empresa Rjinox. NUNCA escreva o nome de nenhum vendedor (Eduardo, Dudu, Jaqueline, Jack, Aline, Alessandra, Ale) nem nenhum número de telefone — nem na legenda, nem na narração, nem no texto que aparece nos banners/imagens/vídeo.`,
    `- NUNCA mostre nem represente nenhum vendedor/atendente/pessoa da equipe em banner, foto ou vídeo gerado. Foque no produto, na cozinha/equipamento e na marca da empresa.`,
    `- Se uma imagem anexada tiver um nome de vendedor ou telefone escrito, o banner gerado a partir dela deve remover isso.`,
    `- Chamada à ação só genérica, sem nome e sem número (ex: "Fale com nosso time!").`,
    `- Paleta de cores obrigatória: use SOMENTE preto, cinza, vermelho e branco em qualquer banner/imagem/vídeo gerado. Nenhuma outra cor (sem azul, verde, amarelo, laranja, roxo, etc.) — nem no fundo, nem em elementos gráficos, nem no texto escrito na arte.`,
    `- NUNCA cite o site/URL da Rjinox em nenhum banner, legenda ou narração — a chamada à ação é sempre pro WhatsApp ("Fale com nosso time!"), nunca "acesse nosso site" nem qualquer endereço de site escrito.`,
    `- ${RJINOX_PRODUCT_RULES}`,
  ];
}

// Como a Rjinox fabrica (Franklin, 2026-10-07): cuba é feita na própria
// fábrica, sempre quadrada/retangular de cantos retos; a empresa não vende
// torneira. Vale pra banner, imagem base e vídeo em movimento (o Veo chegou a
// trocar a cuba quadrada por uma boleada e colocar torneira).
const RJINOX_PRODUCT_RULES =
  // Franklin, 2026-10-28: no Instagram (grade do perfil e Reels sem abrir) a
  // arte aparece cortada em cima/embaixo/lados e o título "Estantes sob
  // medida" do Eduardo saiu cortado. Em 9:16 a grade mostra só o miolo 3:4
  // (corta ~12,5% em cima e embaixo).
  'MARGEM DE SEGURANÇA (obrigatória): todo texto, logo, chamada e o produto ficam dentro da área central da arte — deixe pelo menos 15% da altura livre em cima e 15% embaixo (só fundo/cenário ali) e pelo menos 8% de cada lado. Nenhuma palavra encostada ou perto das bordas; o título fica inteiro, nunca cortado. ' +
  '(In English: keep ALL text, logo and the product inside the central safe area — leave at least 15% empty margin at the top and bottom and 8% on the left and right; nothing important near the edges, because Instagram crops vertical posts in the profile grid.) ' +
  // Franklin, 2026-10-27: "aço inox é brilhoso, não é fosco, não é cinza".
  'O aço inox da Rjinox é SEMPRE BRILHANTE, polido e espelhado: reflexos fortes de luz, superfície clara e reluzente, cara de inox novo de vitrine — NUNCA fosco, opaco, escovado sem brilho ou cinza apagado. Iluminação clara e limpa realçando o brilho do metal. ' +
  'Produtos da Rjinox: toda cuba/tanque de mesa ou bancada é SEMPRE quadrada ou retangular, com cantos retos — NUNCA cuba oval, redonda, boleada ou de cantos arredondados. ' +
  // Franklin, 2026-10-19: os banners continuavam saindo com cuba de canto
  // arredondado. Descrição da peça como ela é feita na fábrica.
  'Como a cuba é feita: chapa de inox dobrada e soldada, com acabamento de ENCONTRO em quina viva — cada canto (entre as paredes e entre a parede e o fundo) é um ângulo reto de 90 graus, como uma caixa quadrada; sem raio, sem curva, sem canto boleado, sem ponta de bico. A borda de cima também é reta, em esquadro. As cubas podem ter tamanhos diferentes e ser retangulares, mas o canto é SEMPRE reto. ' +
  // Franklin, 2026-10-21: "tudo quadrado, chapa com chapa" — vale pra pia também.
  'O mesmo vale pra TODA pia, cuba e tanque sob medida: é peça MONTADA, chapa com chapa, fechando dos lados e embaixo com fundo plano — tudo quadrado, nunca pia redonda de cantos arredondados (o cliente que vê pia redonda na foto vai pedir pia redonda). ' +
  '(In English, for the image model: every sink bowl is an INDUSTRIAL FABRICATED stainless steel box, made of flat sheets folded and welded together — like a rectangular steel tank or a cardboard box: hard sharp creased edges, crisp 90-degree corners where the walls meet each other and the flat bottom, zero corner radius. It is NOT a pressed/drawn domestic kitchen sink — never rounded, coved, curved, soft, oval or pointed corners.) ' +
  // Franklin, 2026-10-19: paneleiro saiu só com os 2 pés de trás e a mesa
  // sem o pé da frente (escondido atrás de uma faixa de texto).
  'Estrutura sempre completa e certa: toda mesa/bancada tem EXATAMENTE 4 pés, um em cada canto (2 na frente, 2 atrás), até o chão e todos visíveis (nunca escondidos atrás de faixa, texto ou selo) — nunca pé a mais, nunca 2 pés juntos na mesma ponta; prateleira superior/paneleiro em cima da mesa tem 4 colunas, DUAS de cada lado (frente e trás em cada ponta), apoiadas no tampo. ' +
  // Franklin, 2026-10-19: logo da RJ Inox = Cristo Redentor de braços abertos,
  // e o Cristo só aparece na logo, junto do nome (saiu uma estátua solta na mesa).
  'Logo da RJ Inox: silhueta preta do Cristo Redentor de braços abertos ao lado de "RJ" em preto e "INOX" em vermelho — nunca outro ícone ou símbolo. O Cristo só aparece DENTRO da logo, junto do nome RJ INOX; NUNCA coloque Cristo, estátua ou silhueta dele solto em outro lugar da imagem (nem na mesa, nem no fundo, nem como enfeite). ' +
  'Esta descrição é só de como DESENHAR os produtos: não escreva na imagem nada sobre cantos, acabamento, solda ou pés. ' +
  'NUNCA mostre torneira (nem misturador, nem bica) em nenhuma mesa, bancada, cuba ou pia — a Rjinox não vende torneira. ' +
  // Franklin, 2026-10-07: um banner extra saiu com bancada de 3 cubas.
  'Cada mesa/bancada tem NO MÁXIMO 2 cubas — nunca 3 ou mais. ' +
  'NUNCA invente produto: mostre só o que a Rjinox fabrica — mesas lisas, mesas e bancadas com 1 ou 2 cubas, tanques, estantes, prateleiras, coifas e sistemas de exaustão, mobílias em aço inox sob medida. Se houver imagem de referência, mostre os MESMOS produtos dela, sem criar modelos novos.';

// Vídeo em movimento da RJ Inox (Franklin, 2026-10-26): no teste do Gemini
// Omni a bancada girou e a IA redesenhou a cuba por dentro/por baixo com
// canto arredondado. Com o produto parado e a câmera só aproximando, a cuba
// da foto ficou quadrada. Tamanho da cuba varia; o canto é sempre reto.
const RJINOX_MOTION_RULES =
  'Movimento: o produto fica PARADO, na mesma posição e no mesmo ângulo da imagem do começo ao fim — a câmera só se aproxima ou se afasta devagar (zoom), com brilho e luz passando no inox. NUNCA gire o produto, nunca gire a câmera em volta dele, nunca mostre o produto de outro lado ou de baixo. ' +
  'A cuba mantém EXATAMENTE a forma da imagem em todos os quadros: caixa de chapa com cantos retos em 90 graus e fundo plano (pode ser quadrada ou retangular, de qualquer tamanho), nunca arredondada. ' +
  '(In English: keep the product perfectly still, same angle as the input image; camera only slow push-in or pull-out; never orbit or rotate; every sink bowl stays a sharp-cornered welded steel box in every frame.)';

// Reforço fixo anexado a todo prompt de banner desse cliente — o planejador
// costuma seguir as regras acima, mas isso não depende dele.
const BANNER_SUFFIX_RJINOX =
  '\n\nREGRAS FIXAS DA MARCA (obrigatórias): não escreva na imagem nenhum nome de pessoa/vendedor nem nenhum número de telefone; ' +
  'não inclua nenhuma pessoa apresentada como vendedor ou atendente (sem rosto nem foto de vendedor); ' +
  'a arte é só da empresa Rjinox e do produto. Se houver imagem de referência com nome ou telefone escrito, remova. ' +
  'Paleta de cores: use SOMENTE preto, cinza, vermelho e branco em toda a imagem (fundo, elementos gráficos, texto) — nenhuma outra cor, em nenhuma hipótese. ' +
  'Não escreva nenhum site/URL/domínio (ex: "www.", ".com", ".com.br") na imagem — a chamada à ação é só pro WhatsApp, nunca pro site. ' +
  RJINOX_PRODUCT_RULES;

// Aplica as regras ao plano gerado, ANTES de gerar banner/vídeo. Muta `plan` e
// `narracaoChoice`. Devolve a lista de campos que precisaram ser limpos (só
// pra log).
const BANNER_SUFFIX_NO_PRICE =
  '\n\nREGRA FIXA: não escreva nenhum preço/valor na imagem (nada de "R$", números de preço, "a partir de"). Se a imagem de referência tiver preço escrito, remova.' +
  // Bug real 2026-09-29 (Kleber): a IA escreveu "(DDD) 9999-9999", um
  // celular inventado e "Visite nossa loja:" vazio no banner.
  ' Não invente nenhum número de telefone/WhatsApp, endereço, site ou @ — a chamada à ação fica sem número (ex: "Peça seu orçamento pelo WhatsApp!"). Não deixe campo de texto vazio ou incompleto (ex: "Visite nossa loja:" sem nada depois).' +
  // Achado 2026-10-07: a IA escreveu "(NÚMERO NÃO INCLUÍDO)" no banner.
  ' Não escreva na imagem nenhum aviso ou observação sobre estas regras (ex: "número não incluído", "sem preço").';

function applyClientContentRules({ client, plan, narracaoChoice }) {
  const touched = [];
  if (!plan) return touched;

  for (const field of ['legenda', 'narrationText']) {
    if (typeof plan[field] === 'string') {
      const cleaned = sanitizeClientText(client, plan[field]);
      if (cleaned !== plan[field]) touched.push(`plan.${field}`);
      plan[field] = cleaned;
    }
  }
  if (plan.legendas && typeof plan.legendas === 'object') {
    for (const [net, text] of Object.entries(plan.legendas)) {
      if (typeof text !== 'string') continue;
      const cleaned = sanitizeClientText(client, text);
      if (cleaned !== text) touched.push(`plan.legendas.${net}`);
      plan.legendas[net] = cleaned;
    }
  }
  if (!isRjinoxClient(client)) {
    if (narracaoChoice && typeof narracaoChoice.narrationText === 'string') {
      narracaoChoice.narrationText = sanitizeClientText(client, narracaoChoice.narrationText);
    }
    if (Array.isArray(plan.banners)) {
      for (const banner of plan.banners) {
        if (banner && typeof banner.prompt === 'string') banner.prompt = stripPrices(banner.prompt) + BANNER_SUFFIX_NO_PRICE;
      }
    }
    return touched;
  }
  if (narracaoChoice && typeof narracaoChoice.narrationText === 'string') {
    const cleaned = sanitizeClientText(client, narracaoChoice.narrationText);
    if (cleaned !== narracaoChoice.narrationText) touched.push('narracao.narrationText');
    narracaoChoice.narrationText = cleaned;
  }
  if (Array.isArray(plan.banners)) {
    for (const banner of plan.banners) {
      if (banner && typeof banner.prompt === 'string') {
        // Se a limpeza esvaziar o prompt (era só um nome/telefone), cai num
        // pedido genérico em vez de mandar prompt vazio pro gerador.
        const cleanedPrompt = sanitizeClientText(client, banner.prompt) || 'Banner publicitário da empresa Rjinox, cozinhas industriais.';
        banner.prompt = cleanedPrompt + BANNER_SUFFIX_RJINOX + BANNER_SUFFIX_NO_PRICE;
      }
    }
  }
  return touched;
}

// Preço escrito/falado numa mídia REAL do cliente (OCR da foto, texto/fala
// do vídeo). Regra pra todo cliente (Franklin, 2026-09-29): foto ou vídeo do
// pedido com preço não é publicado — a geração cria banner e vídeo novos sem
// preço a partir dele (lib/auto-generate.js). Pega "R$ 49,90", "$99,00",
// "149,99" e "49 reais"; não pega medida ("3,80m", "1,50 x 2,00", "2,5kg",
// "92 por 50 e 1,80 de altura" — vídeo do Eduardo, 2026-10-28, virou banner
// e vídeo novos porque a altura da estante foi lida como preço).
const MEDIA_PRICE_RE = new RegExp(
  String.raw`R?\$\s*\d{1,3}(?:\.\d{3})*(?:,\d{2})?|(?<![\d.,]|[x×]\s{0,2}|\bpor\s{1,2})\d{1,3}(?:\.\d{3})*,\d{2}(?![\d%]|[ \t]?(?:metros?|litros?|quilos?|kilos?|gramas?|polegadas?|m²|m2|m³|m|cm|mm|km|kg|g|l|lt|ml|w|v|x|×)(?![a-zA-ZÀ-ú])|[ \t]{0,2}[x×]|[ \t]{1,2}por\b|[ \t]?de[ \t]+(?:altura|largura|comprimento|profundidade|fundo|di[âa]metro|espessura|alto|comprido|alt|larg|comp))|\b\d+\s*reais\b`,
  'i'
);

function findPriceInMediaText(text) {
  const m = MEDIA_PRICE_RE.exec(String(text || ''));
  return m ? m[0].trim() : null;
}

module.exports = { ACADEMIA_CAPTION_RULES, isAcademiaPedido, RJINOX_PRODUCT_RULES, RJINOX_MOTION_RULES, findPriceInMediaText, isRjinoxClient, sanitizeClientText, stripPrices, isAttachmentLabel, findVendorIdentifiers, findWebsiteUrl, promptRulesFor, applyClientContentRules };
