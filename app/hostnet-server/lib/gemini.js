// Chamadas cruas à API do Gemini (aistudio.google.com), compartilhadas entre
// o servidor MCP de automação (lib/mcp-automation-server.js, usado pela
// antiga rotina de nuvem) e o pipeline de geração síncrona dentro do próprio
// servidor (lib/auto-generate.js, ver essa origem pra contexto completo —
// substitui a rotina de nuvem por causa de um bug real de concorrência
// 2026-09-15, ver memória bug-automation-webhook-duplicate-runs-2026-09-15).
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const IMAGE_MODEL = 'gemini-3.1-flash-lite-image';
const TTS_MODEL = 'gemini-3.1-flash-tts-preview';
const VISION_MODEL = 'gemini-3.8-flash';
// Vídeo com movimento real (Franklin, 2026-10-02), botão "Vídeo promocional
// em movimento" no composer. Era o Veo 3.1 Lite; o Google desligou todos os
// Veo da nossa chave em 2026-10-22 (404 "no longer available") e indicou o
// Gemini Omni, pela Interactions API. 720p, 9:16, 8 s (padrão do Franklin; o
// modelo aceita até 15 s, mas sairia mais caro). Desde 2026-11-09 é o 1.2
// Flash (US$ 0,07/s, era US$ 0,10/s no 1.1), testado ao vivo no mesmo dia:
// ~40 s pra gerar, 8 s exatos, com som.
const MOTION_VIDEO_MODEL = 'gemini-omni-1.2-flash';
const MOTION_VIDEO_SECONDS = 8;
const FILES_BASE = 'https://generativelanguage.googleapis.com';

function pcmToWav(pcmBase64, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const pcm = Buffer.from(pcmBase64, 'base64');
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE((sampleRate * channels * bitsPerSample) / 8, 28);
  header.writeUInt16LE((channels * bitsPerSample) / 8, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

// Gera (ou edita, se referenceImages for passado — image-to-image) uma
// imagem via Nano Banana. Retorna Buffer PNG. referenceImages: array de
// {mimeType, base64}.
async function generateImage(prompt, referenceImages = []) {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');
  const parts = [{ text: prompt }];
  for (const img of referenceImages) {
    parts.push({ inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.base64 } });
  }
  const resp = await fetch(
    `${FILES_BASE}/v1beta/models/${IMAGE_MODEL}:generateContent?key=${GEMINI_KEY}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts }] }) }
  );
  const data = await resp.json();
  const imgPart = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  if (!imgPart) throw new Error(`Gemini não retornou imagem: ${JSON.stringify(data).slice(0, 500)}`);
  return Buffer.from(imgPart.inlineData.data, 'base64');
}

// Narração via Gemini TTS. Retorna Buffer WAV (16-bit/24kHz mono).
async function generateTts(text, voice) {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');
  const resp = await fetch(
    `${FILES_BASE}/v1beta/models/${TTS_MODEL}:generateContent?key=${GEMINI_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }),
    }
  );
  const data = await resp.json();
  const audioPart = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  if (!audioPart) throw new Error(`Gemini não retornou áudio: ${JSON.stringify(data).slice(0, 500)}`);
  return pcmToWav(audioPart.inlineData.data);
}

async function uploadVideoToGemini(buffer, mimeType) {
  const start = await fetch(`${FILES_BASE}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': GEMINI_KEY,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(buffer.length),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: `pedido-${Date.now()}` } }),
  });
  if (!start.ok) throw new Error(`Gemini recusou iniciar upload do vídeo: ${start.status} ${await start.text()}`);
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('Gemini não devolveu x-goog-upload-url pro vídeo');

  const uploaded = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Length': String(buffer.length),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: buffer,
  });
  if (!uploaded.ok) throw new Error(`Gemini recusou o upload do vídeo: ${uploaded.status} ${await uploaded.text()}`);
  const body = await uploaded.json();
  return { name: body.file.name, uri: body.file.uri };
}

async function waitForGeminiFileActive(fileName, { timeoutMs = 120000, intervalMs = 3000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${FILES_BASE}/v1beta/${fileName}`, { headers: { 'x-goog-api-key': GEMINI_KEY } });
    const body = await res.json();
    if (body.state === 'ACTIVE') return;
    if (body.state === 'FAILED') throw new Error('Gemini falhou ao processar o vídeo enviado');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('Tempo esgotado esperando o Gemini processar o vídeo');
}

const VIDEO_UNDERSTANDING_PROMPT = `Analise esse vídeo de rede social e responda em português, nessas 5 seções, sempre as 5 mesmo que alguma fique "Nenhum(a)":

VOZ: escreva só "masculina", "feminina", "sintética" ou "nenhuma" — o tipo de voz da PESSOA de verdade que fala no vídeo (se falar mais de uma, a que fala mais). Se a fala for de locutor de IA / voz gerada por computador (narração lisa, sem ruído de ambiente, típica de texto-pra-fala), escreva "sintética". Sem fala, "nenhuma".

DESCRIÇÃO: o que aparece/acontece no vídeo (produto, ambiente, ação).
FALA/NARRAÇÃO: transcrição do que é dito em voz, se houver. Se não houver fala, escreva "Nenhuma".
TEXTOS E OFERTAS NA TELA: qualquer preço, texto, logo ou oferta que apareça escrito na imagem do vídeo. Se não houver, escreva "Nenhum".
LEGENDA SUGERIDA: uma legenda curta e pronta pra postar (2-3 frases, tom comercial, sem hashtag, SEM NENHUM PREÇO/VALOR mesmo que apareça no vídeo), combinando o que foi visto/ouvido com qualquer informação extra fornecida junto do pedido.`;

async function understandVideoUrl(videoUrl, mimeType, extraContext) {
  const videoRes = await fetch(videoUrl);
  if (!videoRes.ok) throw new Error(`Não consegui baixar o vídeo de ${videoUrl}: ${videoRes.status}`);
  const buffer = Buffer.from(await videoRes.arrayBuffer());

  const { name, uri } = await uploadVideoToGemini(buffer, mimeType || 'video/mp4');
  try {
    await waitForGeminiFileActive(name);
    const prompt = extraContext
      ? `${VIDEO_UNDERSTANDING_PROMPT}\n\nContexto extra fornecido pelo cliente junto do pedido: "${extraContext}"`
      : VIDEO_UNDERSTANDING_PROMPT;
    const resp = await fetch(`${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ file_data: { mime_type: mimeType || 'video/mp4', file_uri: uri } }, { text: prompt }] }],
      }),
    });
    const data = await resp.json();
    const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
    if (!text) throw new Error(`Gemini não retornou análise do vídeo: ${JSON.stringify(data)}`);
    return text;
  } finally {
    fetch(`${FILES_BASE}/v1beta/${name}`, { method: 'DELETE', headers: { 'x-goog-api-key': GEMINI_KEY } }).catch(() => {});
  }
}

const READ_TEXT_PROMPT = `Leia esta imagem e transcreva, exatamente como está escrito, TODO texto visível nela: títulos, preços, telefones, nomes de pessoas, logos com texto, letras pequenas, marcas d'água, texto em placas, etiquetas e ao fundo. Uma linha por bloco de texto. NÃO descreva a imagem, só transcreva o texto. Se não houver nenhum texto legível, responda exatamente: NENHUM`;

// Lê todo o texto escrito numa imagem (OCR por visão). Retorna string ('' se
// não há texto). Lança erro se a API falhar mesmo depois de 1 nova tentativa —
// quem chama decide se isso bloqueia (Rjinox) ou só segue sem o texto.
async function readTextFromImage(buffer, mimeType) {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(`${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          contents: [{ parts: [{ text: READ_TEXT_PROMPT }, { inlineData: { mimeType: mimeType || 'image/jpeg', data: buffer.toString('base64') } }] }],
        }),
      });
      const data = await resp.json();
      const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
      if (typeof text !== 'string') throw new Error(`Gemini não retornou leitura da imagem: ${JSON.stringify(data).slice(0, 300)}`);
      const trimmed = text.trim();
      return /^NENHUM\.?$/i.test(trimmed) ? '' : trimmed;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

const PLAN_SCHEMA_DESCRIPTION = `Responda SOMENTE em JSON, exatamente neste formato (sem markdown, sem comentários):
{
  "needsGeneration": boolean,   // false = só publicar a mídia já enviada como está (passthrough)
  "reason": string,             // 1 frase explicando a decisão
  "canDecide": boolean,         // false só se o pedido for genuinamente incompleto/contraditório mesmo vendo tudo (precisa de humano)
  "imagesToUse": [number],      // índices (0-based) das imagens anexadas relevantes pra este pedido específico
  "wantsBanner": boolean,
  "wantsVideo": boolean,
  "useOriginalVideo": boolean,     // true = o vídeo final deve ser o vídeo REAL que o cliente anexou (editado/estabilizado se pedido), não um vídeo novo montado a partir de imagens. Use true sempre que o cliente já anexou um vídeo e quer esse vídeo publicado/consertado (ex: "tira o tremido desse vídeo", "edita esse vídeo"). Use false só quando o cliente claramente quer um vídeo novo criado do zero a partir de imagens/banner (ex: nenhum vídeo foi anexado, ou o pedido pede explicitamente "cria um vídeo novo com essas fotos").
  "banners": [                     // um item POR BANNER que o cliente pediu — se ele pedir "3 banners"/"carrossel de 3 banners", este array tem que ter 3 itens, não 1. Array vazio se wantsBanner for false.
    {
      "prompt": string,            // prompt completo em português pra gerar ESSE banner específico (Nano Banana) — se referenceImageIndex existir, descreva o que MUDAR mantendo o resto igual (ex: "remova o número de telefone, mantenha tudo o resto igual"); senão, descreva o banner do zero
      "referenceImageIndex": number | null  // índice da imagem anexada que serve de base/edição pra ESSE banner específico (cada banner pode usar uma imagem diferente), ou null se for gerado do zero
    }
  ],
  "narrationText": string | null,  // texto da narração do vídeo — usado quando useOriginalVideo for false (vídeo novo montado a partir de imagens) OU quando o cliente escolheu uma voz pro vídeo real dele (a voz é gravada por cima do vídeo dele).
  "legenda": string,               // legenda curta pronta pra postar (a parte que descreve o pedido, ignorando idas-e-vindas de esclarecimento do assistente)
  "legendas": {                    // uma legenda DIFERENTE pra cada rede (texto com outras palavras/ângulo, mesmo assunto), no estilo de cada uma
    "facebook": string,            // 2-4 frases, conversa próxima, chamada pro WhatsApp
    "instagram": string,           // 1-3 frases + 3 a 6 hashtags relevantes no fim
    "tiktok": string,              // 1 frase curta e chamativa + 2 a 4 hashtags
    "youtube": string,             // 2-3 frases descritivas
    "telegram": string             // 1-2 frases diretas
  },
  "burnedCaption": boolean,        // true SOMENTE se o cliente pediu explicitamente legenda queimada na tela do vídeo
  "stabilizeVideo": boolean        // true SOMENTE se o cliente pediu explicitamente pra tirar o tremido/estabilizar um vídeo que ele anexou (ex: "tira o tremido", "vídeo tá tremendo muito", "estabiliza"). Vale tanto com useOriginalVideo:true quanto em passthrough puro.
}`;

// Julgamento central: decide passthrough vs geração, escreve os prompts,
// escolhe quais imagens usar. Substitui o "Passo 3" que antes era feito por
// uma sessão inteira de Claude Code lendo tudo manualmente — agora é uma
// única chamada síncrona ao Gemini com saída em JSON.
async function planPedido({ instructionsText, images, hasVideo, videoAnalysis, narracaoChoice, clientLabel, clientRules }) {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');

  const contextLines = [
    `Você é o planejador de conteúdo da "Máquina de Vendas Online", uma agência que usa IA pra gerar banners e vídeos publicitários pros clientes dela a partir do pedido que cada um manda pelo app.`,
    `Cliente: ${clientLabel}.`,
    `Texto do pedido (pode incluir uma troca de mensagens com um assistente — ignore perguntas de esclarecimento que ficaram sem resposta, use só a parte que descreve o que o cliente realmente quer):\n"""${instructionsText}"""`,
  ];
  if (narracaoChoice && narracaoChoice.narrationText) {
    contextLines.push(`O cliente já escreveu o texto exato da narração, use-o literalmente em "narrationText": "${narracaoChoice.narrationText}"`);
  }
  if (hasVideo && videoAnalysis) {
    contextLines.push(`Um vídeo foi anexado e já foi analisado — use esta análise como contexto (descrição/fala/textos na tela/legenda sugerida):\n"""${videoAnalysis}"""`);
  }
  if (hasVideo && narracaoChoice && narracaoChoice.voice && !narracaoChoice.narrationText) {
    contextLines.push(`O cliente escolheu uma voz de narração (${narracaoChoice.voice}) pro vídeo que ele anexou — a voz vai ser gravada POR CIMA do vídeo dele. "narrationText" é OBRIGATÓRIO neste caso, mesmo com useOriginalVideo:true ou needsGeneration:false: escreva a narração a partir dos textos e ofertas escritos na tela do vídeo (e do pedido, se houver — se o assistente do chat já sugeriu uma narração e o cliente aceitou, use essa), curta o bastante pra caber na duração do vídeo (cerca de 2,5 palavras por segundo de vídeo, no máximo 75 palavras).`);
  }
  contextLines.push(
    `Regras fixas, sempre seguir:`,
    `- Formato de vídeo/banner: vertical 1080x1920 (9:16), sempre.`,
    `- NUNCA queimar legenda/texto de narração na tela do vídeo, a menos que o cliente peça isso explicitamente no texto do pedido.`,
    `- Se alguma imagem anexada claramente não tem relação com o pedido (ex: assunto totalmente diferente do que foi pedido), não inclua o índice dela em "imagesToUse".`,
    `- Conte com cuidado quantos banners o cliente pediu (ex: "3 banners", "carrossel de 3", "monta mais 1 banner além desses 2" = 3 no total) e coloque exatamente essa quantidade de itens em "banners" — nunca menos. Se o pedido for editar vários banners já anexados (ex: "tira o telefone desses banners", com 2+ banners anexados), cada banner editado vira um item separado em "banners", cada um com seu próprio referenceImageIndex apontando pra imagem original dele.`,
    `- Se o pedido só pede pra publicar a mídia já enviada como está (ex: "posta essa foto", "publica esse vídeo"), needsGeneration deve ser false.`,
    `- "legenda" é o texto que vai aparecer como legenda do post — curto, tom comercial, sem repetir perguntas não respondidas.`,
    `- "legendas": cada rede recebe um texto DIFERENTE dos outros (outras palavras, outra frase de abertura) — NUNCA repita a mesma descrição em duas redes, nem copie a "legenda" principal igualzinha.`,
    `- Regra padrão pra todo cliente: construa a legenda a partir do que aparece de fato nas imagens/vídeo anexados (produto, ambiente, texto visível na tela — nunca o preço —, ação) — os clientes normalmente não escrevem pedidos longos, então o conteúdo visual do próprio criativo é a fonte principal da legenda, o texto do pedido é só um complemento quando existir. Se o texto do pedido não descrever o conteúdo (ex: só "Anexei 1 arquivo", sem nenhuma explicação), escreva a legenda inteira baseada só no que foi visto nas imagens/vídeo — nunca deixe a legenda vaga ou genérica por falta de descrição escrita do cliente.`,
    `- "stabilizeVideo" só deve ser true se o cliente reclamou explicitamente de tremido/câmera balançando e pediu pra corrigir — nunca ativar por conta própria só porque o vídeo parece tremido, tem que ser um pedido explícito do cliente.`,
    `- Se o cliente anexou um vídeo real e quer esse vídeo publicado/melhorado (estabilizado, cortado, com banner de acompanhamento, etc.), "useOriginalVideo" deve ser true e o vídeo final tem que ser o dele — nunca substituir o vídeo real do cliente por um vídeo novo gerado a partir de imagens quando ele já mandou o vídeo pronto. Só gerar vídeo do zero (useOriginalVideo:false) quando não há vídeo anexado, ou o cliente pede explicitamente um vídeo novo feito com as fotos.`,
    `- Se "wantsVideo" for true e "useOriginalVideo" for false (vídeo novo sendo montado do zero), "narrationText" é OBRIGATÓRIO — sempre escreva um texto de narração, mesmo que o pedido não descreva exatamente o que falar (nesse caso, baseie-se na legenda e no que já foi visto/pedido). Nunca deixe "narrationText" vazio/null quando essa combinação acontecer.`,
    // Regras específicas do cliente (ex: Rjinox — sem nome/telefone/imagem de
    // vendedor), ver lib/client-content-rules.js. Vazio pra quem não tem.
    ...(Array.isArray(clientRules) ? clientRules : []),
    PLAN_SCHEMA_DESCRIPTION
  );

  const parts = [{ text: contextLines.join('\n\n') }];
  images.forEach((img, i) => {
    parts.push({ text: `[Imagem ${i}]` });
    parts.push({ inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.base64 } });
  });

  const resp = await fetch(
    `${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { responseMimeType: 'application/json' },
      }),
    }
  );
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  if (!text) throw new Error(`Gemini não retornou plano: ${JSON.stringify(data).slice(0, 800)}`);
  let plan;
  try {
    plan = JSON.parse(text);
  } catch (error) {
    throw new Error(`Gemini retornou JSON inválido pro plano: ${text.slice(0, 500)}`);
  }
  return plan;
}

// Texto puro -> JSON (sem imagem). Usado pelas dicas do dia (lib/daily-tips.js).
// Narração do vídeo em movimento usado como abertura de um vídeo maior
// (Franklin, 2026-10-07): o tamanho do vídeo segue este texto. Só fala o que
// tem a dizer — entre ~30 e ~85 s de fala (2,5 palavras/s), sem encher.
async function writeExtendedNarration({ context, rules = [] }) {
  const prompt = [
    'Você escreve a narração (texto falado) de um vídeo vertical de propaganda para redes sociais, em português do Brasil.',
    'O vídeo abre com 8 segundos de um efeito em movimento e continua mostrando as imagens do produto enquanto a voz fala.',
    'Tamanho: o vídeo dura o tempo da fala. Escreva entre 80 e 210 palavras, conforme as informações que existem — mais informação, texto mais longo; pouca informação, texto mais curto. NÃO repita ideias nem encha linguiça só pra alongar.',
    'Comece com uma frase curta de impacto (que combine com o efeito de abertura), depois apresente o produto/serviço e os benefícios, e termine com uma chamada para ação.',
    'Escreva só o texto falado, frases naturais, sem emojis, sem hashtags, sem marcações de cena.',
    ...rules,
    `Informações do pedido:\n${context}`,
    'Responda em JSON: {"narration": "texto"}',
  ].join('\n');
  const result = await generateJson(prompt);
  return String((result && result.narration) || '').trim();
}

// Escolhe, entre quadros de um vídeo, o melhor pra virar a imagem base do
// vídeo em movimento: nítido (sem borrão de câmera em movimento) e mostrando o
// produto inteiro, bem enquadrado. Retorna o índice (0 se não souber).
async function pickBestFrame(buffers) {
  if (!GEMINI_KEY || buffers.length < 2) return 0;
  const parts = [{ text: `Abaixo estão ${buffers.length} quadros (numerados de 0 a ${buffers.length - 1}, na ordem) de um vídeo de produto. Escolha o melhor para ser a imagem de abertura de um anúncio: TOTALMENTE NÍTIDO (descarte qualquer quadro borrado, tremido, desfocado ou com a câmera em movimento), mostrando o PRODUTO INTEIRO e bem enquadrado (não um close de um pedaço), boa luz, sem pessoas em destaque e sem telefone escrito em destaque. Responda só em JSON: {"index": <número>}` }];
  buffers.forEach((buf, i) => {
    parts.push({ text: `Quadro ${i}:` });
    parts.push({ inlineData: { mimeType: 'image/jpeg', data: buf.toString('base64') } });
  });
  const resp = await fetch(`${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } }),
  });
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  const index = Number(JSON.parse(text || '{}').index);
  return Number.isInteger(index) && index >= 0 && index < buffers.length ? index : 0;
}

// RJ Inox (Franklin, 2026-10-19): olha o banner pronto e diz se alguma cuba
// saiu com canto arredondado/boleado ou se apareceu torneira. Devolve
// { ok, problema }. Sem cuba na imagem = ok.
async function checkRjinoxCubas(buffer, mimeType = 'image/png') {
  if (!GEMINI_KEY) return { ok: true };
  const resp = await fetch(`${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({
      contents: [{ parts: [
        { text: 'Olhe com atenção os móveis de aço inox desta imagem. Regras: (1) toda cuba (bojo/tanque de pia) tem cantos RETOS em 90 graus, quadrados, onde as paredes se encontram entre si e com o fundo (encontro em quina viva, como uma caixa), e a borda de cima também em quina reta; (2) toda mesa/bancada tem os 4 pés até o chão, todos visíveis (nenhum pé faltando nem escondido atrás de faixa, texto ou selo); (3) prateleira superior/paneleiro em cima da mesa tem 4 colunas, duas de cada lado; (4) a mesa tem EXATAMENTE 4 pés, um por canto — pé a mais (ex: 3 pés na frente, 2 pés na mesma ponta) é erro; (5) o Cristo Redentor só pode aparecer dentro da logo, junto do nome RJ INOX — estátua ou silhueta do Cristo solta na cena é erro. Responda só em JSON: {"temCuba": boolean, "temMovel": boolean, "cantoArredondado": boolean, "torneira": boolean, "estruturaIncompleta": boolean, "peAMais": boolean, "cristoSolto": boolean, "problema": "frase curta"}. cantoArredondado = true se QUALQUER cuba tiver canto arredondado, boleado, curvo, oval, redondo ou em ponta/bico. torneira = true se aparecer torneira, misturador ou bica. estruturaIncompleta = true se faltar ou estiver escondido algum pé da mesa ou coluna do paneleiro.' },
        { inlineData: { mimeType, data: buffer.toString('base64') } },
      ] }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
  });
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  const r = JSON.parse(text || '{}');
  if (!r.temCuba && !r.temMovel && !r.torneira && !r.cristoSolto) return { ok: true, temCuba: false };
  return { ok: !r.cantoArredondado && !r.torneira && !r.estruturaIncompleta && !r.peAMais && !r.cristoSolto, temCuba: !!r.temCuba, cantoArredondado: !!r.cantoArredondado, problema: r.problema || '' };
}

// Conferência das postagens dos alunos da Academia VIP Saúde (Franklin, 2026-12-15):
// pode esporte, cultura, lazer, treino, alimentação e suplemento LEGAL (o que a loja
// vende), biquíni/roupa curta; não pode órgão sexual/sexo nem droga ilícita — na dúvida de droga ou sexo, bloqueia.
// Recebe as imagens (foto ou quadros do vídeo) + o texto. Devolve { liberado, motivo }.
// Se o próprio Gemini bloquear por segurança, conta como não liberado.
const ACADEMIA_MOD_PROMPT = `Você confere postagens de alunos de uma academia de ginástica antes de irem pras redes sociais da academia.
PODE (libere): esporte, treino, academia, cultura, lazer, passeio, praia, família, comida, alimentação, dieta, humor leve, produtos; roupa de academia ou de praia mesmo curta ou apertada (biquíni, calcinha, sunga, short apertado, top, legging); suplementos LEGAIS vendidos em loja (whey, creatina, vitaminas, pré-treino); bebida alcoólica (cerveja, chope, vinho, uísque, drinks) também pode.
NÃO PODE (bloqueie):
1) órgão sexual à mostra (pênis, vagina, seio com mamilo à mostra) ou pessoas fazendo sexo / ato sexual;
2) droga ilícita: maconha (planta, folha, baseado, cigarro enrolado, "beck"), cocaína ou pó branco em carreira, crack, ecstasy/bala, LSD, lança-perfume, cachimbo/bong/seda de droga, apologia, uso ou venda de droga; anabolizante/esteroide injetável fora de receita;
3) cigarro de qualquer tipo aparecendo na foto/vídeo (cigarro comum, sendo fumado ou na mão, maço de cigarro, cigarro eletrônico/vape/pod, charuto, narguilé).
REGRA DA DÚVIDA (diferente pra cada caso): roupa curta/corpo de biquíni é PERMITIDO, não bloqueie por isso. Mas se houver QUALQUER dúvida de que aparece cigarro ou droga ilícita (qualquer coisa que pareça cigarro ou baseado, pó branco, planta parecida com maconha, comprimido suspeito, objeto de uso de droga) ou de que aparece órgão sexual/sexo, BLOQUEIE.
Responda SOMENTE em JSON: {"liberado": boolean, "motivo": string}  — motivo: 1 frase curta em português explicando o que foi visto (vazio se liberado).`;

async function moderateAcademiaPost(images = [], legenda = '') {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');
  const parts = [{ text: ACADEMIA_MOD_PROMPT + '\n\nTexto da postagem: """' + String(legenda || '').slice(0, 2200) + '"""' }];
  for (const img of images.slice(0, 6)) parts.push({ inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.buffer.toString('base64') } });
  const resp = await fetch(`${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } }),
  });
  const data = await resp.json();
  if (data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason === 'SAFETY' || data?.candidates?.[0]?.finishReason === 'PROHIBITED_CONTENT') {
    return { liberado: false, motivo: 'A IA bloqueou a imagem por segurança (possível conteúdo impróprio).' };
  }
  const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  if (!text) throw new Error(`Gemini não retornou a conferência: ${JSON.stringify(data).slice(0, 300)}`);
  const r = JSON.parse(text);
  return { liberado: r.liberado !== false, motivo: String(r.motivo || '') };
}

async function generateJson(prompt) {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');
  const resp = await fetch(`${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } }),
  });
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  if (!text) throw new Error(`Gemini não retornou texto: ${JSON.stringify(data).slice(0, 300)}`);
  return JSON.parse(text);
}

// Legendas automáticas do Cut Estúdio (Franklin, 2026-10-17): transcrição com
// o tempo de cada trecho, em pedaços curtos pra caber na tela do celular.
// Retorna [{ inicio, fim, texto }] em segundos ([] se não tiver fala).
async function transcribeWithTimestamps(buffer, mimeType = 'audio/mp3') {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');
  const resp = await fetch(`${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      contents: [{ parts: [
        { text: 'Transcreva em português, exatamente, o que é FALADO neste áudio, com o tempo de cada trecho. Divida em trechos curtos de no máximo 6 palavras, seguindo o ritmo da fala. Ignore música e barulhos. Responda só com JSON no formato {"trechos":[{"inicio":0.0,"fim":1.8,"texto":"..."}]}, tempos em segundos com uma casa decimal. Se não tiver fala, responda {"trechos":[]}.' },
        { inlineData: { mimeType, data: buffer.toString('base64') } },
      ] }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
  });
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  if (typeof text !== 'string') throw new Error(`Gemini não transcreveu o áudio: ${JSON.stringify(data).slice(0, 300)}`);
  const list = (JSON.parse(text).trechos || [])
    .map((t) => ({ inicio: Number(t.inicio), fim: Number(t.fim), texto: String(t.texto || '').trim() }))
    .filter((t) => t.texto && Number.isFinite(t.inicio) && Number.isFinite(t.fim) && t.fim > t.inicio);
  return list.sort((a, b) => a.inicio - b.inicio);
}

// Transcreve a narração gravada pelo cliente (MP3) — o texto vira contexto do
// planejador, pra legenda/descrições combinarem com o que ele falou.
async function transcribeAudio(buffer, mimeType = 'audio/mp3') {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');
  const resp = await fetch(`${FILES_BASE}/v1beta/models/${VISION_MODEL}:generateContent?key=${GEMINI_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({
      contents: [{ parts: [
        { text: 'Transcreva em português, exatamente, o que é falado neste áudio. Responda só com a transcrição, sem comentários.' },
        { inlineData: { mimeType, data: buffer.toString('base64') } },
      ] }],
    }),
  });
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  if (typeof text !== 'string') throw new Error(`Gemini não transcreveu o áudio: ${JSON.stringify(data).slice(0, 300)}`);
  return text.trim();
}

// Gera um clipe de 8 s com movimento real (Gemini Omni 1.2 Flash) a partir
// de uma imagem base (foto do cliente, banner ou imagem criada) + descrição
// do movimento. Vertical 9:16, 720p. A chamada é síncrona (background/store
// false): o MP4 volta em base64 dentro de steps[].content. A duração vai em
// response_format.duration (3 a 15 s; sem ela o modelo faz 10 s). Retorna Buffer MP4.
async function generateMotionVideo({ prompt, image, seconds = MOTION_VIDEO_SECONDS }) {
  if (!GEMINI_KEY) throw new Error('GEMINI_API_KEY não configurada no servidor');
  const input = [];
  if (image) input.push({ type: 'image', data: image.base64, mime_type: image.mimeType || 'image/jpeg' });
  input.push({ type: 'text', text: `${prompt}\n\nDuração do vídeo: ${seconds} segundos.` });
  const resp = await fetch(`${FILES_BASE}/v1beta/interactions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
    signal: AbortSignal.timeout(8 * 60 * 1000),
    body: JSON.stringify({
      model: MOTION_VIDEO_MODEL,
      input,
      response_format: { type: 'video', aspect_ratio: '9:16', resolution: '720p', duration: `${seconds}s` },
      background: false,
      store: false,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(`Gemini Omni não aceitou o pedido de vídeo: ${JSON.stringify(data).slice(0, 500)}`);
  const video = (data.steps || [])
    .flatMap((step) => (Array.isArray(step.content) ? step.content : []))
    .find((part) => part?.type === 'video' && part.data);
  if (!video) {
    // Sem vídeo = normalmente filtro de segurança do Google recusou o conteúdo.
    const summary = JSON.stringify(data, (key, value) => (typeof value === 'string' && value.length > 200 ? '…' : value));
    throw new Error(`Gemini Omni não devolveu vídeo: ${summary.slice(0, 500)}`);
  }
  return Buffer.from(video.data, 'base64');
}

module.exports = { moderateAcademiaPost, checkRjinoxCubas, pickBestFrame, writeExtendedNarration, generateMotionVideo, MOTION_VIDEO_SECONDS, generateImage, generateTts, understandVideoUrl, readTextFromImage, planPedido, pcmToWav, generateJson, transcribeAudio, transcribeWithTimestamps };
