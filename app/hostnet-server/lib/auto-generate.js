// Geração automática de conteúdo (banner/vídeo), rodando SÍNCRONA dentro do
// próprio processo do servidor — substitui a antiga rotina de nuvem
// (.claude/skills/gestor-de-geracao-automatica/SKILL.md, desligada em
// 2026-09-15 por causar execuções concorrentes/rate limit em vários
// clientes ao mesmo tempo, ver memória
// bug-automation-webhook-duplicate-runs-2026-09-15 — Franklin pediu
// explicitamente pra tirar a dependência de sessão de nuvem: "o pedido
// precisa sair do usuário e depois que o usuário aprovar é 100% sozinho,
// sem eu e você").
//
// Disparado uma vez, fire-and-forget, logo depois que um pedido novo é
// salvo (ver lib/publish-pedido.js) — nunca por push no GitHub, nunca por
// múltiplas sessões concorrentes. Um `Set` em memória neste mesmo processo
// evita reprocessar o mesmo pedido duas vezes (ex: dispatcher de agendamento
// e um retry manual coincidindo) — muito mais simples e confiável que a
// coordenação via git/commit que a rotina antiga precisava fazer, porque
// agora só existe UM processo tocando isso, não N sessões de nuvem
// concorrentes.
const path = require('path');
const os = require('os');
const fs = require('fs/promises');
const { execFile } = require('child_process');
const execFileAsync = require('util').promisify(execFile);
const { listGithubFolder, listGithubFolderOrNull, putFileToGithub, deleteFileFromGithub } = require('./github');
const { loadUsers, saveUsers } = require('./users');
const { checkAndConsumeCall } = require('./call-limit');
const { checkAndConsumeMedia, checkAndConsumeMotion, refundMotion, PLAN_CREDITS } = require('./media-quota');
const { checkRjinoxCubas, pickBestFrame, generateImage, generateTts, understandVideoUrl, planPedido, transcribeAudio, readTextFromImage, generateMotionVideo, writeExtendedNarration } = require('./gemini');
const { ACADEMIA_CAPTION_RULES, isAcademiaPedido, sanitizeClientText, promptRulesFor, applyClientContentRules, isAttachmentLabel, findPriceInMediaText, isRjinoxClient, RJINOX_PRODUCT_RULES, RJINOX_MOTION_RULES } = require('./client-content-rules');
const { detectMediaText, checkGeneratedImage, describeBlock } = require('./media-text-detection');
const { checarNicho, AVISO_NICHO_FILE } = require('./nicho-check');
const { extractSharpVideoFrames, buildMotionIntroVideo, motionIntroLayout, ffprobeDuration, prepareClientNarration, standardizeToCanvas, buildNarratedSlideshow, buildTransitionSlideshow, stabilizeVideo, mixMusicUnderVideo, narrateOverVideo, ensureReelsFormat, extractVideoFrame } = require('./media-pipeline');

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
// webm = vídeo gravado pela câmera dentro do app (bug real 2026-09-29, Kleber:
// sem isso o vídeo era ignorado e só a foto saía). Sobe pra revisão já como
// .mp4 (ver reelsName), porque Facebook/Instagram não aceitam webm.
const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm'];
const DEFAULT_VOICE = 'Kore';
// Sorteio de voz/música do modo automático combinado (vídeo + imagem sem
// texto) — mesmo catálogo da caixa "Voz e música" do composer.
const AUTO_VOICES = ['Achernar', 'Achird', 'Algenib', 'Algieba', 'Alnilam', 'Aoede', 'Autonoe', 'Callirrhoe', 'Charon', 'Despina', 'Enceladus', 'Erinome', 'Fenrir', 'Gacrux', 'Iapetus', 'Kore', 'Laomedeia', 'Leda', 'Orus', 'Puck', 'Pulcherrima', 'Rasalgethi', 'Sadachbia', 'Sadaltager', 'Schedar', 'Sulafat', 'Umbriel', 'Vindemiatrix', 'Zephyr', 'Zubenelgenubi'];
// Regra pra todo usuário (Franklin, 2026-09-25): a narração criada tem o
// mesmo tipo de voz de quem fala nos vídeos do usuário — homem → voz
// masculina, mulher → voz feminina. Só muda se ele escolher uma voz na caixa.
// Gêneros das vozes do Gemini TTS conforme a documentação do Google.
const MALE_VOICES = ['Puck', 'Charon', 'Fenrir', 'Orus', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Algenib', 'Rasalgethi', 'Alnilam', 'Schedar', 'Achird', 'Zubenelgenubi', 'Sadachbia', 'Sadaltager'];
const FEMALE_VOICES = ['Zephyr', 'Kore', 'Leda', 'Aoede', 'Callirrhoe', 'Autonoe', 'Despina', 'Erinome', 'Laomedeia', 'Achernar', 'Gacrux', 'Pulcherrima', 'Vindemiatrix', 'Sulafat'];

function voiceGenderFromAnalysis(analysis) {
  const m = /VOZ:\s*\**\s*(masculina|feminina)/i.exec(String(analysis || ''));
  return m ? (m[1].toLowerCase() === 'masculina' ? 'masculina' : 'feminina') : null;
}

function randomVoiceFor(gender) {
  const list = gender === 'masculina' ? MALE_VOICES : gender === 'feminina' ? FEMALE_VOICES : AUTO_VOICES;
  return list[Math.floor(Math.random() * list.length)];
}

function randomMusic() {
  return AUTO_MUSICS[Math.floor(Math.random() * AUTO_MUSICS.length)];
}
const AUTO_MUSICS = [
  // só músicas sem reivindicação no YouTube (ver lib/musicas-liberadas.js)
  'musica-Advertising-2.mp3', 'musica-Business-Corporate-Music.mp3', 'musica-Corporate.mp3', 'musica-Corporate-Business-Background.mp3', 'musica-Real-Estate-Construction-1.mp3', 'musica-Real-Estate-Construction-2.mp3', 'musica-The-Future-Beat.mp3',
  // trilhas próprias alegres (lib/trilhas.js): comercial, reels e alegria
  'musica-Alegria-Festa-No-Bairro.mp3', 'musica-Alegria-Dia-De-Sol.mp3', 'musica-Alegria-Conquista.mp3', 'musica-Alegria-Choro-Alegre.mp3', 'musica-Alegria-Familia-Feliz.mp3', 'musica-Alegria-Manha-Animada.mp3', 'musica-Comercial-Corporativo-Animado.mp3', 'musica-Comercial-Loja-De-Construcao.mp3', 'musica-Comercial-Tecnologia.mp3', 'musica-Comercial-Oferta-Relampago.mp3', 'musica-Comercial-Luxo-Elegante.mp3', 'musica-Comercial-Servico-De-Confianca.mp3', 'musica-Comercial-Cozinha-Profissional.mp3', 'musica-Reels-Pop-Energetico.mp3', 'musica-Reels-Funk-Leve.mp3', 'musica-Reels-Trap-Motivacional.mp3', 'musica-Reels-Lofi-Tranquilo.mp3', 'musica-Reels-Edm-Verao.mp3', 'musica-Reels-Viral-Divertido.mp3', 'musica-Reels-Transformacao.mp3',
];

const { musicaSegura } = require('./musicas-liberadas');

const processing = new Set();

// Etapa atual de cada pedido sendo criado, pra tela "Minhas criações"
// mostrar a porcentagem e o que está acontecendo (Franklin, 2026-10-20).
// Só em memória: some quando o pedido termina (ou o servidor reinicia).
const { AsyncLocalStorage } = require('async_hooks');
const { makeStoriesCuts } = require('./stories-cortes');
const progressStore = new AsyncLocalStorage();
const progress = new Map();
function step(percent, label) {
  const key = progressStore.getStore();
  if (!key) return;
  const cur = progress.get(key);
  if (cur && cur.percent >= percent) return; // nunca volta pra trás
  progress.set(key, { percent, label, at: Date.now() });
}
function getProgress({ client, pasta }) {
  return progress.get(`${client}/${pasta}`) || null;
}

function extOf(name) {
  return (name.split('.').pop() || '').toLowerCase();
}

function mimeFromExt(name) {
  const ext = extOf(name);
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'mp4') return 'video/mp4';
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'm4v') return 'video/x-m4v';
  if (ext === 'webm') return 'video/webm';
  return 'application/octet-stream';
}

// Nome do vídeo depois do ensureReelsFormat: quando converte, o arquivo vira
// mp4 (webm sempre converte).
function reelsName(name, converted) {
  return converted ? name.replace(/\.[^.]+$/, '.mp4') : name;
}

async function downloadBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Falha ao baixar ${url}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function uploadTextFile({ owner, repo, token, basePath, filename, content, subfolder }) {
  const filePath = subfolder ? `${basePath}/${subfolder}/${filename}` : `${basePath}/${filename}`;
  const base64Content = Buffer.from(content, 'utf-8').toString('base64');
  return putFileToGithub({ owner, repo, token, path: filePath, message: `geração automática: ${filePath}`, base64Content });
}

async function uploadBinaryFile({ owner, repo, token, basePath, filename, buffer, subfolder }) {
  const filePath = subfolder ? `${basePath}/${subfolder}/${filename}` : `${basePath}/${filename}`;
  return putFileToGithub({ owner, repo, token, path: filePath, message: `geração automática: ${filePath}`, base64Content: buffer.toString('base64') });
}

// Encurta um texto de narração pra caber em `seconds` de fala (~2,5
// palavras/s): mantém frases inteiras enquanto couberem; se nem a primeira
// couber, corta nas palavras.
// Foto-modelo de uma bancada real da RJ Inox (cubas de caixa, quina viva),
// anexada a todo banner/imagem base da RJ Inox: só texto não bastava, a IA
// de imagem insistia na cuba arredondada de pia de casa (teste 2026-10-19).
// modelo2 = foto de bancada de 1 cuba mandada pelo Franklin no mesmo dia
// ("as cubas são assim, o canto é reto, tipo quadrado"). Só RJ Inox.
let rjinoxModelRefs = null;
function rjinoxModels() {
  if (!rjinoxModelRefs) {
    // rjinox-logo.jpg: logo real (Cristo Redentor + RJ preto + INOX vermelho),
    // Franklin, 2026-10-19 — a IA inventava outro ícone no lugar do Cristo.
    rjinoxModelRefs = ['rjinox-cuba-modelo.jpg', 'rjinox-cuba-modelo2.jpg', 'rjinox-logo.jpg'].map((name) => ({
      mimeType: 'image/jpeg',
      base64: require('fs').readFileSync(path.join(__dirname, '..', 'assets', name)).toString('base64'),
    }));
  }
  return rjinoxModelRefs;
}
const RJINOX_MODEL_NOTE = '\n\nAs TRÊS ÚLTIMAS imagens anexadas são referências fixas da RJ Inox. As duas primeiras são só FOTOS-MODELO de como a RJ Inox fabrica: cuba em formato de caixa, cantos retos em quina viva (tipo quadrado), mesa com 4 pés. Se aparecer cuba ou mesa, desenhe exatamente nesse formato. Não copie o fundo, o enquadramento nem a composição dessas fotos-modelo, e não coloque cuba onde o pedido não tem. A terceira é a LOGO OFICIAL da RJ Inox: silhueta preta do Cristo Redentor de braços abertos + "RJ" em preto + "INOX" em vermelho. Sempre que a arte tiver a logo, use EXATAMENTE essa (mesmo símbolo do Cristo, mesmas cores e letras); nunca invente outro ícone, símbolo ou desenho de logo. O Cristo só existe dentro da logo, colado no nome: NUNCA coloque o Cristo, uma estátua ou a silhueta dele solta em outro lugar da imagem. Toda mesa tem exatamente 4 pés, um em cada canto — nunca pé a mais.';
// Foto real SEM cuba (mesa lisa, prateleira...): a IA copiava a cuba das
// fotos-modelo e inventava produto (Danielle, 2026-10-27). Aí vai só a logo.
const RJINOX_NO_CUBA_NOTE = '\n\nA ÚLTIMA imagem anexada é a LOGO OFICIAL da RJ Inox: silhueta preta do Cristo Redentor de braços abertos + "RJ" em preto + "INOX" em vermelho. Sempre que a arte tiver a logo, use EXATAMENTE essa; nunca invente outro ícone. O Cristo só existe dentro da logo. IMPORTANTE: o produto da foto de referência NÃO tem cuba — o banner NÃO pode ter cuba, pia, tanque nem bojo em lugar nenhum; desenhe o produto exatamente como ele é na foto (mesma mesa, mesmas prateleiras, mesmos pés). Toda mesa tem exatamente 4 pés, um em cada canto.';
function withRjinoxModel(client, prompt, referenceImages, { noCuba = false } = {}) {
  if (!isRjinoxClient(client)) return { prompt, referenceImages };
  if (noCuba) return { prompt: prompt + RJINOX_NO_CUBA_NOTE, referenceImages: [...referenceImages, rjinoxModels()[2]] };
  return { prompt: prompt + RJINOX_MODEL_NOTE, referenceImages: [...referenceImages, ...rjinoxModels()] };
}

// RJ Inox (Franklin, 2026-10-19): banner com cuba de canto arredondado,
// torneira ou pé faltando é refeito UMA vez (eram 2: deixava o pedido lento
// demais). Se a 2ª também sair com aviso, fica ela (a conferência é rigorosa
// e descartar deixava o pedido sem banner) — o cliente decide na aprovação.
// Se a conferência falhar (erro da IA), o banner segue.
async function fixRjinoxCubas(generated, prompt, referenceImages, label, { noCuba = false } = {}) {
  let buf = generated;
  for (let attempt = 0; attempt < 2; attempt++) {
    const check = await checkRjinoxCubas(buf).catch(() => ({ ok: true }));
    // Foto real sem cuba e o banner saiu com cuba = produto inventado.
    if (noCuba && check.temCuba) { check.ok = false; check.problema = 'cuba inventada: o produto real não tem cuba'; }
    if (check.ok) return buf;
    if (attempt === 1) break;
    console.log(`[auto-generate] ${label}: cuba fora da regra (${check.problema}) — refazendo`);
    buf = await generateImage(noCuba
      ? `${prompt}\n\nATENÇÃO: a versão anterior saiu ERRADA (${check.problema}). Gere de novo SEM nenhuma cuba, pia, tanque ou bojo — o produto é exatamente o da foto de referência — com a estrutura completa (4 pés visíveis na mesa, 4 colunas no paneleiro), sem torneira.`
      : `${prompt}\n\nATENÇÃO: a versão anterior saiu ERRADA (${check.problema || 'cuba com canto arredondado'}). Gere de novo com TODAS as cubas de cantos retos em 90 graus, quadrados, acabamento de encontro em quina viva, sem nenhum canto arredondado, boleado ou em bico, sem torneira, e com a estrutura completa (4 pés visíveis na mesa, 4 colunas no paneleiro).`, referenceImages);
  }
  console.error(`[auto-generate] ${label}: conferência da cuba/estrutura avisou 2 vezes — fica a última versão`);
  return buf;
}

// RJ Inox (Franklin, 2026-10-21): a foto que o PRÓPRIO cliente anexa também
// segue a regra da cuba. Achado real: a Jaqueline mandou uma imagem da
// internet com cuba de fundo arredondado, que foi publicada e virou a base do
// vídeo em movimento e do anúncio. Cuba de canto arredondado = a IA edita só
// a cuba (canto reto, chapa com chapa), mantendo textos, logo e o resto. Se a
// edição falhar ou continuar redonda, segue a foto original.
async function squareRjinoxCubas(img, label) {
  const check = await checkRjinoxCubas(img.buffer, img.mimeType).catch(() => ({ ok: true }));
  if (check.ok || !check.cantoArredondado) return null;
  // Só a foto vai junto (sem fotos-modelo nem logo): com elas a IA acrescentava
  // uma cuba nova em cima da mesa e pendurava a logo na foto real (Danielle,
  // 2026-10-27).
  const edit = { prompt: 'Edite a imagem anexada. Mantenha TUDO exatamente igual — todos os textos e letras, as cores, o fundo, o enquadramento, o tamanho e a posição da mesa, os pés e a prateleira. Mude SOMENTE a(s) cuba(s) que JÁ EXISTEM na imagem: ela é uma caixa feita de chapa de inox dobrada e soldada, chapa com chapa, com TODOS os cantos retos em 90 graus (entre as paredes e entre as paredes e o fundo), fundo plano e quadrado, quina viva — nada de canto arredondado, boleado, curvo, oval ou redondo. NÃO acrescente cuba nova, logo, texto, torneira nem nenhum objeto que não esteja na foto.', referenceImages: [{ mimeType: img.mimeType, base64: img.buffer.toString('base64') }] };
  try {
    const fixed = await generateImage(edit.prompt, edit.referenceImages);
    const recheck = await checkRjinoxCubas(fixed).catch(() => ({ ok: true }));
    if (recheck.cantoArredondado) {
      console.error(`[auto-generate] ${label}: cuba continuou arredondada depois da edição — fica a foto original`);
      return null;
    }
    console.log(`[auto-generate] ${label}: cuba arredondada (${check.problema}) — corrigida pra canto reto`);
    return fixed;
  } catch (error) {
    console.error(`[auto-generate] ${label}: não consegui corrigir a cuba:`, error.message);
    return null;
  }
}

async function shineRjinoxPhoto(buffer) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-brilho-'));
  try {
    const inp = path.join(dir, 'in');
    const out = path.join(dir, 'out.jpg');
    await fs.writeFile(inp, buffer);
    await execFileAsync('ffmpeg', ['-y', '-i', inp, '-frames:v', '1',
      '-vf', 'normalize=strength=0.5,eq=gamma=1.12:contrast=1.28:saturation=0.9,colorbalance=bm=0.03,unsharp=5:5:0.9',
      '-q:v', '2', out, '-loglevel', 'error']);
    return await fs.readFile(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function shortenForSeconds(text, seconds) {
  const maxWords = Math.floor(seconds * 2.5);
  const sentences = String(text || '').replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]*/g) || [];
  let out = '';
  for (const sentence of sentences) {
    const candidate = `${out} ${sentence.trim()}`.trim();
    if (candidate.split(' ').length > maxWords) break;
    out = candidate;
  }
  if (!out && sentences.length > 0) out = sentences[0].trim().split(' ').slice(0, maxWords).join(' ');
  return out;
}

// "🔇 Sem narração" / "🔇 Sem música" na caixa de voz e música (Franklin,
// 2026-10-27: a pessoa pode querer o vídeo sem som). Sem música: o nome não
// existe na pasta de músicas, então todo ponto que mixa música já pula.
// Sem narração: o vídeo montado usa um áudio mudo no lugar da voz (a duração
// do vídeo segue esse áudio).
const SEM_AUDIO = 'nenhuma';

// Clientes com o vídeo estabilizado sempre, sem precisar pedir (ver o uso
// em doProcessPedido).
const AUTO_STABILIZE_CLIENTS = ['eduardo-rjinox'];
async function silentWavBuffer(seconds, workDir) {
  const out = path.join(workDir, 'silencio.wav');
  await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', String(seconds), out, '-loglevel', 'error']);
  return fs.readFile(out);
}

// Ponto de entrada. client = nome exato da pasta (ex: "kleber-construcao"),
// pasta = nome da subpasta do pedido (ex: "app-20260915-195319").
// Voz escolhida na caixa "Voz e música" sobre o vídeo REAL do cliente — antes
// era ignorada nesse caso (só a música valia). Só roda quando o cliente
// escolheu uma voz de propósito; sem escolha, o vídeo segue com o áudio
// original (regra 3 das simplificações do composer, CLAUDE.md). Falhar aqui
// nunca trava o pedido: devolve o vídeo sem a narração.
async function narrateIfVoiceChosen({ narracaoChoice, plan, videoPath, workDir, label }) {
  if (!narracaoChoice || !narracaoChoice.voice || narracaoChoice.voice === SEM_AUDIO) return videoPath;
  const text = narracaoChoice.narrationText || plan.narrationText || plan.legenda;
  if (!text) return videoPath;
  try {
    const wavPath = path.join(workDir, 'narracao-cliente.wav');
    await fs.writeFile(wavPath, await generateTts(text, narracaoChoice.voice));
    const outPath = path.join(workDir, 'video-narrado.mp4');
    await narrateOverVideo(videoPath, wavPath, outPath);
    return outPath;
  } catch (error) {
    console.error(`[auto-generate] narração sobre o vídeo falhou pra ${label}:`, error.message);
    return videoPath;
  }
}

async function processPedido({ client, pasta }) {
  const key = `${client}/${pasta}`;
  if (processing.has(key)) {
    return { skipped: 'already_processing' };
  }
  processing.add(key);
  progress.set(key, { percent: 5, label: '📥 Recebendo seus arquivos', at: Date.now() });
  try {
    return await progressStore.run(key, () => doProcessPedido({ client, pasta }));
  } finally {
    processing.delete(key);
    progress.delete(key);
  }
}

async function doProcessPedido({ client, pasta }) {
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const token = process.env.GITHUB_TOKEN;
  if (!owner || !repo || !token) throw new Error('Configuração do servidor incompleta (GitHub)');

  const basePath = `.claude/skills/${client}/${pasta}`;

  const existingRevisao = await listGithubFolderOrNull({ owner, repo, token, path: `${basePath}/revisao` });
  if (existingRevisao !== null) {
    return { skipped: 'already_has_revisao' };
  }

  const root = await listGithubFolder({ owner, repo, token, path: basePath });
  const rootFiles = root.filter((e) => e.type === 'file');

  const statusEntry = rootFiles.find((f) => f.name === 'geracao-status.json');
  let previousStatus = null;
  if (statusEntry) {
    try {
      const raw = await downloadBuffer(statusEntry.download_url);
      previousStatus = JSON.parse(raw.toString('utf-8'));
    } catch {
      previousStatus = null;
    }
  }
  if (previousStatus && ['done', 'done_passthrough', 'failed_permanent'].includes(previousStatus.status)) {
    return { skipped: `already_${previousStatus.status}` };
  }

  // Pedido marcado pras redes da Academia VIP Saúde → descrição com o
  // repertório da academia (ACADEMIA_CAPTION_RULES).
  let contentRules = promptRulesFor(client);
  const redesFile = rootFiles.find((f) => f.name.toLowerCase() === 'redes.json');
  if (redesFile) {
    try {
      const redes = JSON.parse((await downloadBuffer(redesFile.download_url)).toString('utf-8'));
      if (isAcademiaPedido(redes)) contentRules = [...contentRules, ...ACADEMIA_CAPTION_RULES];
    } catch { /* sem redes legíveis: regras de sempre */ }
  }

  const instrucoesEntry = rootFiles.find((f) => f.name === 'instrucoes.txt');
  if (!instrucoesEntry) {
    return { skipped: 'no_instrucoes' };
  }
  const instrucoesRaw = (await downloadBuffer(instrucoesEntry.download_url)).toString('utf-8');
  const instructionsText = instrucoesRaw.replace(/^Enviado por:.*\n\n/, '');

  // Postagem automática (Franklin, 2026-09-25): cliente só escolheu as
  // fotos/vídeos e tocou em Publicar, sem escrever nada → publica a mídia como
  // está, com descrição escrita pela IA (diferente por rede), sem precisar
  // aprovar. Só conta texto do CLIENTE; o rótulo "Anexei N arquivos:" e as
  // falas do assistente não contam.
  const clientTyped = instructionsText
    .split(/\n(?=Cliente:|Assistente:)/)
    .filter((block) => block.startsWith('Cliente:'))
    .map((block) => block.replace(/^Cliente:\s*/, '').trim())
    .filter((line) => line && !isAttachmentLabel(line));
  const autoMode = clientTyped.length === 0;

  const narracaoEntry = rootFiles.find((f) => f.name === 'narracao.json');
  let narracaoChoice = null;
  if (narracaoEntry) {
    try {
      narracaoChoice = JSON.parse((await downloadBuffer(narracaoEntry.download_url)).toString('utf-8'));
    } catch {
      narracaoChoice = null;
    }
  }
  const noVoice = !!(narracaoChoice && narracaoChoice.voice === SEM_AUDIO);

  const mediaEntries = rootFiles.filter((f) => {
    const ext = extOf(f.name);
    if (/^narracao-cliente\./i.test(f.name)) return false; // voz gravada, não é vídeo pra publicar
    return IMAGE_EXT.includes(ext) || VIDEO_EXT.includes(ext);
  });

  // Botão "Vídeo promocional em movimento" (Franklin, 2026-10-02): o vídeo do
  // pedido sai com movimento real (Veo, 8 s) em vez do slideshow.
  const motionRequested = !!(narracaoChoice && narracaoChoice.motionVideo);
  // Tempo do efeito em movimento: 8 s (padrão) ou 15 s, que o cliente escolhe
  // no composer (Franklin, 2026-11-09).
  let motionSeconds = motionRequested && Number(narracaoChoice.motionSeconds) === 15 ? 15 : 8;

  // Vídeo em movimento sem foto anexada: a imagem base é criada pela IA a
  // partir do texto do pedido, então não precisa de mídia.
  if (mediaEntries.length === 0 && !motionRequested) {
    await writeStatus({ owner, repo, token, basePath }, {
      status: 'failed_permanent',
      lastError: 'Pedido sem nenhuma mídia anexada (nem imagem nem vídeo) — precisa de revisão manual do Franklin.',
    });
    return { result: 'failed_permanent', reason: 'no_media' };
  }

  const imageEntries = mediaEntries.filter((f) => IMAGE_EXT.includes(extOf(f.name)));
  const videoEntries = mediaEntries.filter((f) => VIDEO_EXT.includes(extOf(f.name)));

  const imageBuffers = await Promise.all(
    imageEntries.map(async (f) => ({ name: f.name, mimeType: mimeFromExt(f.name), buffer: await downloadBuffer(f.download_url) }))
  );
  if (isRjinoxClient(client)) {
    await Promise.all(imageBuffers.map(async (img) => {
      const fixed = await squareRjinoxCubas(img, `foto ${img.name} de ${basePath}`);
      if (!fixed) return;
      img.name = img.name.replace(/\.[^.]+$/, '') + '-cuba-reta.png';
      img.mimeType = 'image/png';
      img.buffer = fixed;
    }));
    // Inox é brilhante, não fosco/cinza (Franklin, 2026-10-27): toda foto real
    // da RJ Inox ganha mais luz nos tons médios, contraste e nitidez antes de
    // virar banner, vídeo ou post. Se o ffmpeg falhar, segue a foto como veio.
    await Promise.all(imageBuffers.map(async (img) => {
      const shiny = await shineRjinoxPhoto(img.buffer).catch((error) => {
        console.error(`[auto-generate] brilho da foto ${img.name} de ${basePath} falhou:`, error.message);
        return null;
      });
      if (!shiny) return;
      img.name = img.name.replace(/\.[^.]+$/, '') + '.jpg';
      img.mimeType = 'image/jpeg';
      img.buffer = shiny;
    }));
  }

  let videoAnalysis = null;
  if (videoEntries.length > 0) {
    try {
      videoAnalysis = await understandVideoUrl(videoEntries[0].download_url, mimeFromExt(videoEntries[0].name), instructionsText);
    } catch (error) {
      videoAnalysis = null; // Segue sem análise — plano decide com o que tem, ou marca canDecide:false.
    }
  }

  // Tipo de voz do usuário: o do vídeo deste pedido (e fica guardado no
  // cadastro dele); pedido sem vídeo/sem fala usa o último guardado.
  let voiceGender = voiceGenderFromAnalysis(videoAnalysis);
  try {
    const usersForVoice = await loadUsers();
    const voiceUser = usersForVoice.find((u) => u.client === client);
    if (voiceUser) {
      if (voiceGender && voiceUser.voiceGender !== voiceGender) {
        voiceUser.voiceGender = voiceGender;
        await saveUsers(usersForVoice);
      } else if (!voiceGender) {
        voiceGender = voiceUser.voiceGender || null;
      }
    }
  } catch (error) {
    console.error(`[auto-generate] não consegui ler/gravar o tipo de voz de ${client}:`, error.message);
  }
  // Voz padrão da narração criada (quando o cliente não escolheu nenhuma).
  const autoVoice = randomVoiceFor(voiceGender);

  // Narração gravada pelo próprio cliente no app (narracao-cliente.*,
  // Franklin 2026-09-25): substitui a voz de IA no vídeo montado e o que ele
  // falou vira base da legenda. Falhou a conversão → segue com voz de IA.
  let clientNarration = null;
  const clientNarrationEntry = rootFiles.find((f) => /^narracao-cliente\./i.test(f.name));
  if (clientNarrationEntry) {
    try {
      const prepared = await prepareClientNarration(await downloadBuffer(clientNarrationEntry.download_url), clientNarrationEntry.name);
      let transcript = '';
      try {
        transcript = await transcribeAudio(prepared.mp3Buffer, 'audio/mp3');
      } catch (error) {
        console.error(`[auto-generate] não consegui transcrever a narração de ${basePath}:`, error.message);
      }
      clientNarration = { ...prepared, transcript };
    } catch (error) {
      console.error(`[auto-generate] narração gravada ilegível em ${basePath}, usando voz de IA:`, error.message);
    }
  }
  // Opção "🎙️ Usar a voz do meu vídeo" (Franklin, 2026-10-08; desde
  // 2026-10-13 fica em Pedidos prontos e vale pra qualquer vídeo que o app
  // monta, com ou sem movimento): o áudio do vídeo que o cliente anexou vira
  // a narração, sem voz de IA — o vídeo dura o tempo dessa fala (máx. 90 s).
  if (!clientNarration && narracaoChoice && narracaoChoice.motionVideoVoice && videoEntries.length > 0) {
    try {
      const prepared = await prepareClientNarration(await downloadBuffer(videoEntries[0].download_url), videoEntries[0].name);
      if (!(prepared.duration > 1)) throw new Error('vídeo sem fala/áudio');
      let transcript = '';
      let transcribed = false;
      try {
        transcript = await transcribeAudio(prepared.mp3Buffer, 'audio/mp3');
        transcribed = true;
      } catch (error) {
        console.error(`[auto-generate] não consegui transcrever a voz do vídeo de ${basePath}:`, error.message);
      }
      // Som sem fala (só barulho/música): usa a voz de IA no lugar.
      if (transcribed && String(transcript || '').replace(/[\[(][^\])]*[\])]/g, ' ').trim().split(/\s+/).filter(Boolean).length < 3) {
        throw new Error('vídeo sem fala');
      }
      // fromVideo: o vídeo original já tem essa voz — não narrar por cima dele.
      clientNarration = { ...prepared, transcript, fromVideo: true };
    } catch (error) {
      console.error(`[auto-generate] voz do vídeo do cliente indisponível em ${basePath}, usando voz de IA:`, error.message);
    }
  }
  const planInstructions = clientNarration && clientNarration.transcript
    ? `${instructionsText}\nCliente (narração que ele gravou com a própria voz — use como base da legenda): "${clientNarration.transcript}"`
    : instructionsText;
  const saveClientNarration = async () => {
    if (!clientNarration) return;
    try {
      await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename: 'narracao.mp3', buffer: clientNarration.mp3Buffer });
    } catch (error) {
      console.error(`[auto-generate] não consegui salvar a narração pra revisão em ${basePath}:`, error.message);
    }
  };
  const narrateOverWithClient = async (videoPath, workDir) => {
    const wavPath = path.join(workDir, 'narracao-cliente.wav');
    await fs.writeFile(wavPath, clientNarration.wavBuffer);
    const outPath = path.join(workDir, 'video-voz-cliente.mp4');
    await narrateOverVideo(videoPath, wavPath, outPath);
    return outPath;
  };

  const imagesForPlan = imageBuffers.map((img) => ({ mimeType: img.mimeType, base64: img.buffer.toString('base64') }));

  // Lê TUDO que está escrito/falado nas mídias do pedido (imagens por OCR,
  // vídeo pela análise acima). O texto fica salvo pra todos os clientes; só a
  // Rjinox bloqueia (nome/telefone de vendedor) — ver lib/media-text-detection.js.
  const detection = await detectMediaText({ client, imageBuffers, videoEntries, videoAnalysis });
  try {
    await uploadTextFile({ owner, repo, token, basePath, filename: 'texto-detectado.json', content: JSON.stringify(detection.record, null, 2) });
  } catch (error) {
    console.error(`[auto-generate] não consegui salvar texto-detectado.json em ${basePath}:`, error.message);
  }
  // RJ Inox: conteúdo de outro assunto (não inox/cozinha industrial) fica com
  // aviso na aprovação e só publica se confirmarem — lib/nicho-check.js.
  try {
    const mediaText = [...detection.record.images, ...detection.record.videos].map((x) => x.text).filter(Boolean).join('\n');
    const aviso = await checarNicho({ client, images: imagesForPlan, videoAnalysis, mediaText, instructionsText });
    if (aviso) {
      await uploadTextFile({ owner, repo, token, basePath, filename: AVISO_NICHO_FILE, content: JSON.stringify(aviso, null, 2) });
      console.log(`[auto-generate] ${basePath}: fora do nicho (${aviso.assunto}) — aprovação vai pedir confirmação`);
    }
  } catch (error) {
    console.error(`[auto-generate] conferência de nicho falhou em ${basePath} (segue sem aviso):`, error.message);
  }
  const blocks = [...detection.blocks];
  const blockedFiles = detection.blockedFiles;
  const vendorBlocksInfo = () => blocks.map((b) => ({ ...b, message: describeBlock(b) }));
  const blockedStatus = async () => {
    await writeStatus({ owner, repo, token, basePath }, {
      status: 'blocked_vendor_identifier',
      lastError: blocks.map(describeBlock).join(' '),
      vendorBlocks: vendorBlocksInfo(),
    });
    return { result: 'blocked_vendor_identifier', blocks: blocks.length };
  };

  let plan;
  step(15, '🧠 Entendendo seu pedido e escrevendo os textos');
  try {
    plan = await planPedido({
      instructionsText: planInstructions,
      images: imagesForPlan,
      hasVideo: videoEntries.length > 0,
      videoAnalysis,
      narracaoChoice,
      clientLabel: client,
      clientRules: contentRules,
    });
  } catch (error) {
    // Gemini fora do ar ou sem crédito não trava postagem de conteúdo pronto
    // (Franklin, 2026-10-28: "só trava quando for usar o Gemini" — Jaqueline
    // mandou "só publique do jeito que está" e o pedido morreu porque os
    // créditos acabaram). Com mídia anexada, os originais vão pra aprovação
    // sem descrição escrita pela IA; banner/vídeo novo não sai (precisa da IA).
    if (mediaEntries.length === 0) {
      await writeStatus({ owner, repo, token, basePath }, {
        status: 'failed_permanent',
        lastError: `Falha ao planejar o pedido via Gemini: ${error.message}`,
      });
      return { result: 'failed_permanent', reason: 'plan_error', error: error.message };
    }
    console.error(`[auto-generate] ${basePath}: Gemini indisponível no planejamento, segue só com os originais:`, error.message);
    plan = { canDecide: true, needsGeneration: false, legenda: null, planFallback: error.message };
  }

  // Modo automático combinado (Franklin, 2026-09-25, 3ª dica): vídeo + imagem
  // sem texto → além de publicar os originais, cria 1 banner a partir da
  // imagem e 1 vídeo feito do banner com voz e música sorteadas; imagem
  // original + banner viram carrossel. Só foto ou só vídeo: publica como está.
  const autoCombo = autoMode && imageBuffers.length > 0 && videoEntries.length > 0;
  let videoBannerIndex = null; // índice do banner que só serve de slide do vídeo (4ª dica)
  // 5ª dica (Franklin, 2026-09-25): 2 a 5 imagens, sem vídeo e sem texto →
  // um banner diferente por imagem (cada um lendo a própria imagem), carrossel
  // com originais + banners, e um vídeo com transições alternando original e
  // banner, narração e música sorteadas, que vira Reels.
  const autoCarousel = autoMode && videoEntries.length === 0 && imageBuffers.length >= 2 && imageBuffers.length <= 5;
  // Dica 1.1 (Franklin, 2026-09-30): 1 imagem, sem texto, com a dica 1.1
  // marcada no app (marcador gravado por lib/publish-pedido.js) → cria 1
  // banner a partir da imagem e publica as duas (original + banner) como posts.
  const autoBanner = autoMode && videoEntries.length === 0 && imageBuffers.length === 1
    && rootFiles.some((f) => f.name === 'modo-automatico-banner.txt');
  // Dica 1.2 (Franklin, 2026-10-19): 1 foto ou banner, sem texto → 1 banner +
  // o "vídeo barato" do tamanho da narração (até 90 s): uma imagem diferente
  // a cada 8 s, com zoom e transições, primeiro o material do pedido (foto e
  // banner) e só o que faltar vira banner novo. Sem Veo, sem cota de movimento.
  const autoVideo = autoMode && videoEntries.length === 0 && imageBuffers.length === 1
    && rootFiles.some((f) => f.name === 'modo-automatico-video.txt');
  if (autoMode) {
    plan.canDecide = true;
    plan.needsGeneration = autoCombo || autoCarousel || autoBanner || autoVideo;
  }
  if (autoVideo) {
    const assunto = plan.legenda || 'o produto/serviço mostrado na imagem';
    plan.wantsBanner = true;
    plan.banners = [{
      prompt: `Crie um banner publicitário vertical 1080x1920, chamativo e profissional, a partir da imagem de referência: leia o que aparece nela (produto, textos, ambiente) e use como base (mesmo produto, cores e estilo), com layout diferente dela. Tema: ${assunto}. Título curto e forte, chamada pra ação pro WhatsApp.`,
      referenceImageIndex: 0,
    }];
    plan.wantsVideo = true;
    plan.useOriginalVideo = false;
    plan.imagesToUse = [0];
    if (!plan.narrationText) plan.narrationText = plan.legenda || null;
    narracaoChoice = {
      ...(narracaoChoice || {}),
      voice: (narracaoChoice && narracaoChoice.voice) || autoVoice,
      music: (narracaoChoice && narracaoChoice.music) || randomMusic(),
    };
  }
  if (autoBanner) {
    const assunto = plan.legenda || 'o produto/serviço mostrado na imagem';
    plan.wantsBanner = true;
    plan.banners = [{
      prompt: `Crie um banner publicitário vertical 1080x1920, chamativo e profissional, a partir da imagem de referência: leia o que aparece nela (produto, textos, ambiente) e use como base (mesmo produto, cores e estilo). Tema: ${assunto}. Título curto e forte, chamada pra ação pro WhatsApp.`,
      referenceImageIndex: 0,
    }];
    plan.wantsVideo = false;
    plan.useOriginalVideo = false;
  }
  if (autoCarousel) {
    const assunto = plan.legenda || 'o produto/serviço mostrado nas imagens';
    const estilos = [
      'estilo moderno e limpo, título grande no topo',
      'estilo promocional vibrante, com faixa de destaque diagonal',
      'estilo elegante e premium, fundo escuro com detalhes dourados',
      'estilo dinâmico de Reels, texto em blocos coloridos',
      'estilo minimalista, muito espaço em branco e produto em destaque',
    ];
    plan.wantsBanner = true;
    plan.banners = imageBuffers.map((_, i) => ({
      prompt: `Crie um banner publicitário vertical 1080x1920 a partir da imagem de referência: leia o que aparece nela (produto, textos, ambiente) e use isso como ideia principal. ${estilos[i % estilos.length]} — visual diferente dos outros banners da mesma série. Contexto geral: ${assunto}. Título curto e forte, chamada pra ação pro WhatsApp.`,
      referenceImageIndex: i,
    }));
    plan.wantsVideo = true;
    plan.useOriginalVideo = false;
    plan.imagesToUse = imageBuffers.map((_, i) => i);
    if (!plan.narrationText) plan.narrationText = plan.legenda || null;
    const pick = (list) => list[Math.floor(Math.random() * list.length)];
    narracaoChoice = {
      ...(narracaoChoice || {}),
      voice: (narracaoChoice && narracaoChoice.voice) || autoVoice,
      music: (narracaoChoice && narracaoChoice.music) || pick(AUTO_MUSICS),
    };
  }
  if (autoCombo) {
    // Marcador lido na publicação (publishAll em lib/auto-publish.js).
    try {
      await uploadTextFile({ owner, repo, token, basePath, filename: 'modo-automatico-combo.txt', content: 'Pedido automático vídeo + imagem (3ª dica): publica tudo + carrossel.' });
    } catch (error) {
      console.error(`[auto-generate] não consegui gravar o marcador do modo combinado em ${basePath}:`, error.message);
    }
    const assunto = plan.legenda || 'o produto/serviço mostrado na imagem e no vídeo';
    plan.wantsBanner = true;
    plan.banners = [{
      prompt: `Crie um banner publicitário vertical 1080x1920, chamativo e profissional, usando a imagem de referência como base (mesmo produto, cores e estilo). Tema: ${assunto}. Título curto e forte, chamada pra ação pro WhatsApp.`,
      referenceImageIndex: 0,
    }];
    // 4ª dica (vídeo + 2 imagens): um 2º banner, com visual DIFERENTE do
    // primeiro, feito da 2ª imagem — só ele vira o vídeo (não sai como foto),
    // pra o banner do vídeo não ficar igual ao banner da imagem.
    if (imageBuffers.length >= 2) {
      videoBannerIndex = 1;
      plan.banners.push({
        prompt: `Crie um banner publicitário vertical 1080x1920 usando a imagem de referência como base, com layout e composição DIFERENTES de um banner comum: outra disposição dos elementos, outra tipografia e outra cor de destaque, estilo dinâmico de vídeo/Reels. Tema: ${assunto}. Frase de impacto curta e chamada pra ação pro WhatsApp.`,
        referenceImageIndex: 1,
      });
    }
    plan.wantsVideo = true;
    plan.useOriginalVideo = false;
    plan.imagesToUse = [];
    if (!plan.narrationText) plan.narrationText = plan.legenda || null;
    const pick = (list) => list[Math.floor(Math.random() * list.length)];
    narracaoChoice = {
      ...(narracaoChoice || {}),
      voice: (narracaoChoice && narracaoChoice.voice) || autoVoice,
      music: (narracaoChoice && narracaoChoice.music) || pick(AUTO_MUSICS),
    };
  }

  // Cliente gravou a narração e mandou fotos, mas o plano não previa vídeo
  // montado: monta o vídeo com as fotos e a voz dele (é pra isso que ele gravou).
  if (clientNarration && imageBuffers.length > 0 && !plan.wantsVideo) {
    plan.canDecide = true;
    plan.needsGeneration = true;
    plan.wantsVideo = true;
    plan.useOriginalVideo = false;
    if (autoMode && !autoCombo && !autoCarousel) {
      plan.wantsBanner = false;
      plan.banners = [];
    }
    if (!Array.isArray(plan.imagesToUse) || plan.imagesToUse.length === 0) plan.imagesToUse = imageBuffers.map((_, i) => i);
  }

  // Regra pra todo cliente (Franklin, 2026-09-29): foto/vídeo do pedido que
  // mostra preço NÃO é publicado. No lugar, cria banner (a partir de cada
  // mídia com preço, com o preço removido) e vídeo feito dos banners, e
  // publica só o conteúdo novo. Vídeo com preço sem nenhuma foto junto: um
  // quadro do vídeo vira a base do banner.
  // DESLIGADA em 2026-10-28 (Franklin: "se eu não mandar fazer, não tem que
  // fazer"): o app só cria banner/vídeo quando o cliente pede. Vídeo do
  // Eduardo com "1,80 de altura" virou banner + vídeo novo sem ninguém pedir.
  // O preço detectado continua gravado em texto-detectado.json, só não cria nada.
  const onlyPublish = /só publique minhas fotos\/vídeos do jeito que estão/i.test(instructionsText);
  const pricedFiles = new Map();
  const pricedVideos = videoEntries.filter((v) => pricedFiles.has(v.name));
  let pricedImageIdx = imageBuffers.map((img, i) => (pricedFiles.has(img.name) ? i : -1)).filter((i) => i >= 0);
  if (pricedVideos.length > 0 && imageBuffers.every((img) => blockedFiles.has(img.name) || pricedFiles.has(img.name))) {
    try {
      const frame = await extractVideoFrame(await downloadBuffer(pricedVideos[0].download_url), pricedVideos[0].name);
      const frameName = 'quadro-do-video.jpg';
      imageBuffers.push({ name: frameName, mimeType: 'image/jpeg', buffer: frame });
      imagesForPlan.push({ mimeType: 'image/jpeg', base64: frame.toString('base64') });
      pricedFiles.set(frameName, pricedFiles.get(pricedVideos[0].name));
      pricedImageIdx.push(imageBuffers.length - 1);
    } catch (error) {
      console.error(`[auto-generate] não consegui tirar um quadro do vídeo com preço em ${basePath}:`, error.message);
    }
  }
  if (pricedImageIdx.length > 0 || pricedVideos.length > 0) {
    for (const name of pricedFiles.keys()) blockedFiles.add(name);
    plan.canDecide = true;
    plan.needsGeneration = true;
    plan.wantsBanner = true;
    plan.banners = Array.isArray(plan.banners) ? plan.banners.filter((b) => b && b.prompt) : [];
    const referenced = new Set(plan.banners.map((b) => b.referenceImageIndex));
    const assunto = plan.legenda || 'o produto mostrado na imagem';
    for (const i of pricedImageIdx) {
      if (referenced.has(i)) continue;
      plan.banners.push({
        prompt: `Crie um banner publicitário vertical 1080x1920, chamativo e profissional, a partir da imagem de referência (mesmo produto, cores e estilo). A imagem de referência mostra PREÇO — o banner NÃO pode ter preço nenhum, nem etiqueta de preço. Tema: ${assunto}. Título curto e forte, chamada pra ação pro WhatsApp.`,
        referenceImageIndex: i,
      });
    }
    if (!plan.wantsVideo || pricedVideos.length > 0) {
      plan.wantsVideo = true;
      plan.useOriginalVideo = false;
      plan.imagesToUse = [];
    }
    if (!plan.narrationText) plan.narrationText = plan.legenda || null;
    narracaoChoice = {
      ...(narracaoChoice || {}),
      voice: (narracaoChoice && narracaoChoice.voice) || autoVoice,
      music: (narracaoChoice && narracaoChoice.music) || randomMusic(),
    };
    console.warn(`[auto-generate] ${basePath}: mídia com preço (${[...pricedFiles.entries()].map(([f, v]) => `${f}: ${v}`).join('; ')}) — original fica de fora, gera banner/vídeo sem preço`);
  }

  // Vídeo em movimento pedido no botão: sempre gera 1 vídeo (conta 1 da cota
  // de vídeos do plano), feito pelo Veo a partir da foto/banner do pedido.
  if (motionRequested) {
    plan.canDecide = true;
    plan.needsGeneration = true;
    plan.wantsVideo = true;
    plan.useOriginalVideo = false;
  }

  // Sem o plano da IA, nenhum caminho acima pode ligar a criação de banner/vídeo
  // (ela também depende do Gemini) — publica só o que o cliente mandou.
  if (plan.planFallback || onlyPublish) {
    plan.needsGeneration = false;
    plan.wantsBanner = false;
    plan.wantsVideo = false;
  }

  if (!plan.canDecide) {
    await writeStatus({ owner, repo, token, basePath }, {
      status: 'failed_permanent',
      lastError: `Pedido incompleto/ambíguo mesmo após análise: ${plan.reason || '(sem motivo informado)'}`,
    });
    return { result: 'failed_permanent', reason: 'cannot_decide' };
  }

  // Estabilização automática (Franklin, 2026-10-27: "pro Eduardo, vendedor da
  // RJ Inox, tirar o tremido dos vídeos dele"): todo vídeo dele passa pelo
  // vidstab sem precisar pedir. Vídeo firme sai praticamente igual (o vidstab
  // só corrige o movimento que detecta). Vídeo já editado no Cut Studio Pro
  // fica de fora (a pessoa já viu o resultado).
  if (AUTO_STABILIZE_CLIENTS.includes(client) && videoEntries.length > 0
    && !/editado no Cut Studio Pro/i.test(instructionsText)) {
    plan.stabilizeVideo = true;
    plan.stabilizeAuto = true;
  }

  // Regras de conteúdo por cliente (hoje só Rjinox: sem nome/telefone/imagem
  // de vendedor) — limpa legenda/narração e reforça os prompts de banner ANTES
  // de gerar qualquer coisa. Ver lib/client-content-rules.js.
  const cleanedFields = applyClientContentRules({ client, plan, narracaoChoice });
  if (cleanedFields.length > 0) {
    console.warn(`[auto-generate] ${basePath}: regras do cliente limparam ${cleanedFields.join(', ')}`);
  }

  // ---- Passthrough: só publicar a mídia já enviada, sem gerar nada ----
  if (!plan.needsGeneration) {
    step(70, '📁 Guardando nas suas criações');
    let passthroughUploaded = 0;
    for (const img of imageBuffers) {
      if (blockedFiles.has(img.name)) continue; // nome/telefone de vendedor (Rjinox) — não publica
      await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename: img.name, buffer: img.buffer });
      passthroughUploaded += 1;
    }
    for (const vid of videoEntries) {
      if (blockedFiles.has(vid.name)) continue;
      passthroughUploaded += 1;
      let buf = await downloadBuffer(vid.download_url);
      // Estabilização só quando o cliente pede explicitamente (ver
      // lib/gemini.js, plan.stabilizeVideo) — nunca aplicada sozinha.
      if (plan.stabilizeVideo) {
        const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-stab-'));
        try {
          const rawPath = path.join(workDir, `raw-${vid.name}`);
          const stabPath = path.join(workDir, `stab-${vid.name}`);
          await fs.writeFile(rawPath, buf);
          await stabilizeVideo(rawPath, stabPath);
          buf = await fs.readFile(stabPath);
        } catch (error) {
          // Estabilização é melhoria, não crítica — se falhar, publica o
          // vídeo original em vez de travar o pedido inteiro.
          console.error(`[auto-generate] estabilização falhou pra ${basePath}/${vid.name}:`, error.message);
        } finally {
          await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      if ((clientNarration && !clientNarration.fromVideo) || (!clientNarration && narracaoChoice && narracaoChoice.voice)) {
        const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-voz-'));
        try {
          const rawPath = path.join(workDir, `raw-${vid.name}`);
          await fs.writeFile(rawPath, buf);
          // Voz gravada pelo cliente tem prioridade sobre a voz de IA escolhida.
          const outPath = clientNarration
            ? await narrateOverWithClient(rawPath, workDir).catch((error) => {
              console.error(`[auto-generate] voz do cliente sobre ${basePath}/${vid.name} falhou:`, error.message);
              return rawPath;
            })
            : await narrateIfVoiceChosen({ narracaoChoice, plan, videoPath: rawPath, workDir, label: `${basePath}/${vid.name}` });
          buf = await fs.readFile(outPath);
        } finally {
          await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      // Música escolhida na caixa "Voz e música" vale aqui também — bug real
      // 2026-09-23 (Alessandra): pedido "coloca uma música no vídeo, deixa a
      // narração que está no vídeo" caiu neste caminho (só publicar, sem
      // gerar) e a música escolhida era ignorada; só o caminho de geração
      // (useOriginalVideo) mixava. Mixa por baixo do áudio original, sem
      // trocar a fala. Vem DEPOIS da narração: antes, a narração abaixava
      // o fundo (música junto) e a música sumia (Jaqueline, 2026-10-27).
      if (narracaoChoice && narracaoChoice.music) {
        const candidate = path.join(__dirname, '..', 'public', 'audio', 'musicas', musicaSegura(narracaoChoice.music));
        const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-mix-'));
        try {
          await fs.access(candidate);
          const rawPath = path.join(workDir, `raw-${vid.name}`);
          const mixedPath = path.join(workDir, 'video-com-musica.mp4');
          await fs.writeFile(rawPath, buf);
          await mixMusicUnderVideo(rawPath, candidate, mixedPath);
          buf = await fs.readFile(mixedPath);
        } catch (error) {
          console.error(`[auto-generate] mixagem de música falhou pra ${basePath}/${vid.name}:`, error.message);
        } finally {
          await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      const reels = await ensureReelsFormat(buf, vid.name);
      buf = reels.buffer;
      await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename: reelsName(vid.name, reels.converted), buffer: buf });
    }
    if (passthroughUploaded === 0 && blocks.length > 0) return blockedStatus();
    if (plan.legenda) {
      await uploadTextFile({ owner, repo, token, basePath, filename: 'legenda.txt', content: plan.legenda });
    }
    await saveLegendas({ owner, repo, token, basePath, plan });
    await saveClientNarration();
    await storiesCutsSafe({ owner, repo, token, basePath });
    await writeStatus({ owner, repo, token, basePath }, {
      status: 'done_passthrough',
      note: plan.planFallback ? `IA indisponível (${plan.planFallback}); só os originais foram pra aprovação, sem descrição escrita pela IA.` : plan.stabilizeVideo ? (plan.stabilizeAuto ? 'Vídeo estabilizado automaticamente (regra do cliente, vidstab).' : 'Vídeo estabilizado a pedido do cliente (vidstab).') : undefined,
      ...(blocks.length > 0 ? { vendorBlocks: vendorBlocksInfo() } : {}),
    });
    // Pedido automático também passa pela aprovação (Franklin, 2026-10-05):
    // tudo que o app cria ou altera (mídia ou texto) aparece pro cliente
    // aprovar antes de publicar.
    return { result: 'done_passthrough', stabilized: !!plan.stabilizeVideo };
  }

  // ---- Precisa gerar: checar cota (chamada + mídia) ----
  const users = await loadUsers();
  const user = users.find((u) => u.client === client);

  // Modo automático nunca trava por cota: sem cota, publica só os originais.
  let callBlocked = false;
  // Plano em créditos não tem limite de pedidos por dia: o cliente cria
  // quantas vezes quiser e só para quando os créditos acabam (Franklin,
  // 2026-10-26). O limite de chamadas segue valendo pras perguntas ao suporte.
  if (user && !PLAN_CREDITS[user.plan]) {
    const callResult = checkAndConsumeCall(user);
    if (!callResult.allowed) {
      if (!autoMode) {
        await saveUsers(users);
        await writeStatus({ owner, repo, token, basePath }, { status: 'quota_blocked_call_limit', lastError: callResult.error });
        return { result: 'quota_blocked_call_limit' };
      }
      callBlocked = true;
    }
  }

  // Um item por banner pedido (ex: "3 banners" → 3 itens) — achado real
  // 2026-09-16: a versão anterior só sabia gerar 1 banner, sempre, mesmo
  // quando o cliente pedia vários ("total 3 banners" virava 1 banner
  // silenciosamente, 4 tentativas seguidas com o mesmo resultado errado).
  const bannerSpecs = plan.wantsBanner && Array.isArray(plan.banners) ? plan.banners.filter((b) => b && b.prompt) : [];
  let allowBanner = bannerSpecs.length > 0 && !callBlocked;
  let allowVideo = !!plan.wantsVideo && !callBlocked;
  let motionAllowed = true;
  const mediaLimitInfo = {};

  if (user && !callBlocked) {
    if (allowBanner) {
      const r = checkAndConsumeMedia(user, 'images', bannerSpecs.length);
      mediaLimitInfo.images = { requested: bannerSpecs.length, allowed: r.allowed, error: r.error };
      allowBanner = r.allowed;
    }
    if (allowVideo) {
      const r = checkAndConsumeMedia(user, 'videos', 1);
      mediaLimitInfo.videos = { requested: 1, allowed: r.allowed, error: r.error };
      allowVideo = r.allowed;
    }
    // Sub-limite mensal de vídeo em movimento: sem vaga, o vídeo sai sem
    // movimento (slideshow) em vez de travar o pedido.
    if (allowVideo && motionRequested) {
      let r = checkAndConsumeMotion(user, motionSeconds);
      mediaLimitInfo.motion = { requested: 1, allowed: r.allowed, error: r.error };
      // Sem crédito pros 15 s, mas com crédito pros 8 s: faz com 8 s e avisa.
      if (!r.allowed && motionSeconds === 15) {
        r = checkAndConsumeMotion(user, 8);
        if (r.allowed) {
          motionSeconds = 8;
          mediaLimitInfo.motion = { requested: 1, allowed: false, error: 'Os créditos deste mês não davam para os 15 segundos de movimento (55 créditos): o vídeo saiu com 8 segundos de movimento (35 créditos).' };
        }
      }
      motionAllowed = r.allowed;
    }
    await saveUsers(users);
  }

  if (callBlocked) await saveUsers(users);
  if (!allowBanner && !allowVideo && !autoMode) {
    await writeStatus({ owner, repo, token, basePath }, {
      status: 'quota_blocked_media_limit',
      lastError: 'Cota mensal de imagens/vídeos por IA esgotada pro plano deste cliente.',
      mediaLimit: mediaLimitInfo,
    });
    return { result: 'quota_blocked_media_limit' };
  }

  // ---- Gerar de verdade ----
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-gen-'));
  try {
    // Gera cada banner pedido — um a um, pra uma falha isolada (ex: Gemini
    // recusou um prompt específico) não derrubar os outros que já deram
    // certo. bannerBuffers[i] pode ficar null se aquele item falhou.
    const bannerBuffers = [];
    if (allowBanner) {
      for (const rawSpec of bannerSpecs) {
        const baseRefs = [];
        if (typeof rawSpec.referenceImageIndex === 'number' && imagesForPlan[rawSpec.referenceImageIndex]) {
          baseRefs.push(imagesForPlan[rawSpec.referenceImageIndex]);
        }
        // RJ Inox: foto-modelo da cuba/mesa vai junto (ver withRjinoxModel),
        // menos quando a foto real não tem cuba (aí só a logo).
        let noCuba = false;
        if (isRjinoxClient(client) && baseRefs.length > 0) {
          const ref = await checkRjinoxCubas(Buffer.from(baseRefs[0].base64, 'base64'), baseRefs[0].mimeType).catch(() => null);
          noCuba = !!ref && ref.temCuba === false;
        }
        const withModel = withRjinoxModel(client, rawSpec.prompt, baseRefs, { noCuba });
        const spec = { ...rawSpec, prompt: withModel.prompt };
        const referenceImages = withModel.referenceImages;
        step(25, '🎨 Criando o banner');
        try {
          let generated = await generateImage(spec.prompt, referenceImages);
          if (detection.enforce) {
            // Rjinox: a IA pode inventar nome/telefone/site mesmo sem ser
            // pedido — lê o banner pronto; se tiver, refaz UMA vez com
            // instrução reforçada; se ainda tiver (ou não der pra ler),
            // descarta.
            let check = await checkGeneratedImage(generated);
            if (!check.ok) {
              const retryPrompt = `${spec.prompt}\n\nATENÇÃO: a versão anterior saiu com nome de pessoa, número de telefone ou site/URL escrito na imagem. Gere de novo SEM nenhum nome de pessoa, SEM nenhum número de telefone e SEM nenhum site/URL em lugar nenhum da imagem.`;
              generated = await generateImage(retryPrompt, referenceImages);
              check = await checkGeneratedImage(generated);
              if (!check.ok) {
                blocks.push({
                  file: `banner ${bannerBuffers.length + 1}`,
                  kind: 'banner',
                  reason: check.error ? 'unverified' : 'vendor_identifier',
                  phones: check.found ? check.found.phones : [],
                  names: check.found ? check.found.names : [],
                  urls: check.found ? check.found.urls : [],
                  detail: check.error || undefined,
                });
                generated = null;
              }
            }
          }
          if (generated && isRjinoxClient(client)) {
            generated = await fixRjinoxCubas(generated, spec.prompt, referenceImages, `banner de ${basePath}`, { noCuba });
          }
          // Todo cliente: banner não pode sair com preço (a IA às vezes copia a
          // etiqueta da foto de referência). Refaz uma vez; se ainda tiver, descarta.
          if (generated) {
            const priceIn = async (buf) => findPriceInMediaText(await readTextFromImage(buf, 'image/png').catch(() => ''));
            if (await priceIn(generated)) {
              generated = await generateImage(`${spec.prompt}

ATENÇÃO: a versão anterior saiu com PREÇO escrito na imagem. Gere de novo SEM nenhum preço, valor ou etiqueta de preço.`, referenceImages);
              if (await priceIn(generated)) {
                console.error(`[auto-generate] banner de ${basePath} saiu com preço duas vezes — descartado`);
                generated = null;
              }
            }
          }
          bannerBuffers.push(generated);
        } catch (error) {
          console.error(`[auto-generate] falha ao gerar 1 dos ${bannerSpecs.length} banners de ${basePath}:`, error.message);
          bannerBuffers.push(null);
        }
      }
    }
    // Banner usado como slide do vídeo: o banner próprio do vídeo (4ª dica)
    // se existir; senão, o primeiro banner válido.
    const bannerBuffer = (videoBannerIndex !== null && bannerBuffers[videoBannerIndex]) || bannerBuffers.find(Boolean) || null;

    // Vídeo em movimento (botão do composer): imagem base + descrição do
    // movimento → clipe de 8 s do Veo, com música e (se escolhida) narração
    // por cima. Devolve null se falhar — aí o pedido cai no slideshow de
    // sempre, pra o cliente nunca ficar sem vídeo.
    let motionFallback = null;
    // Opção "Usar como abertura de um vídeo maior" (Franklin, 2026-10-07): os
    // 8 s do Veo abrem e a continuação é o vídeo barato (imagens com movimento
    // de câmera). O tamanho segue o texto falado, no máximo 90 s. Continuação
    // começa pela imagem base limpa (as letras que o Veo deforma voltam
    // certas), depois as outras fotos e o banner do pedido.
    const buildExtendedFromIntro = async ({ introPath, base, pedidoTexto }) => {
      let narrationWavBuffer;
      if (clientNarration) {
        narrationWavBuffer = clientNarration.wavBuffer;
      } else if (noVoice) {
        narrationWavBuffer = await silentWavBuffer(24, workDir);
      } else {
        let text = (narracaoChoice && narracaoChoice.narrationText) || '';
        if (!text) {
          const context = [
            pedidoTexto && `Pedido do cliente: ${pedidoTexto}`,
            plan.legenda && `Legenda do post: ${plan.legenda}`,
            plan.narrationText && `Rascunho de narração: ${plan.narrationText}`,
          ].filter(Boolean).join('\n') ||'Propaganda do produto/serviço do cliente.';
          step(55, '✍️ Escrevendo o texto da narração');
          text = await writeExtendedNarration({ context, rules: contentRules }).catch(() => '');
          text = sanitizeClientText(client, text) || plan.narrationText || plan.legenda || '';
        }
        if (!text) throw new Error('sem texto de narração pro vídeo maior');
        step(60, '🎙️ Gravando a voz da narração');
        narrationWavBuffer = await generateTts(shortenForSeconds(text, 85), (narracaoChoice && narracaoChoice.voice) || autoVoice);
      }
      const narrationWavPath = path.join(workDir, 'narracao-longa.wav');
      await fs.writeFile(narrationWavPath, narrationWavBuffer);

      // Uma foto, banner ou trecho de vídeo diferente a cada ~8 s (Franklin, 2026-10-07).
      // Primeiro o material do cliente (custo zero): a imagem base, as fotos,
      // trechos dos vídeos dele e os banners do pedido. Só o que faltar vira
      // banner novo da IA (~R$ 0,19 cada), com visual diferente a cada um.
      // Esses banners fazem parte do vídeo e não contam na cota de imagens.
      const { slots } = motionIntroLayout(await ffprobeDuration(narrationWavPath), motionSeconds);
      const sources = [base.buffer];
      // Vídeos do cliente entram como TRECHOS em movimento (até 2 por vídeo,
      // começando em 15% e 55% da duração), sem o som original.
      const videoClips = [];
      for (const v of videoEntries.filter((entry) => !blockedFiles.has(entry.name))) {
        if (1 + videoClips.length >= slots) break;
        const videoBuf = await downloadBuffer(v.download_url).catch(() => null);
        if (!videoBuf) continue;
        const clipPath = path.join(workDir, `continuacao-video-${videoClips.length}${path.extname(v.name) || '.mp4'}`);
        await fs.writeFile(clipPath, videoBuf);
        const dur = await ffprobeDuration(clipPath).catch(() => 0);
        for (const fraction of dur >= 16 ? [0.15, 0.55] : [0]) {
          if (1 + videoClips.length >= slots) break;
          videoClips.push({ video: clipPath, start: Number((dur * fraction).toFixed(2)) });
        }
      }
      const addSource = (buf) => { if (buf && !sources.includes(buf) && sources.length < slots - videoClips.length) sources.push(buf); };
      imageBuffers.forEach((img) => { if (!blockedFiles.has(img.name)) addSource(img.buffer); });
      const imageSlotsLeft = () => slots - videoClips.length;
      bannerBuffers.forEach(addSource);
      const references = sources.map((buf) => ({ mimeType: buf[0] === 0x89 ? 'image/png' : 'image/jpeg', base64: buf.toString('base64') }));
      const looks = [
        'fundo escuro elegante com luz lateral e destaque no produto',
        'composição diagonal dinâmica com faixas na cor da marca',
        'close no produto com detalhes do acabamento e título grande',
        'ambiente real de uso, iluminado, com o produto em destaque',
        'layout minimalista com bastante espaço e um título forte',
        'produto em ângulo diferente, com brilho de luz passando',
        'chamada para ação em destaque na parte de baixo',
        'vários ângulos do produto na mesma arte, estilo catálogo',
      ];
      const missing = Math.max(0, imageSlotsLeft() - sources.length);
      const extras = await Promise.all(Array.from({ length: missing }, async (_, i) => {
        const fake = { banners: [{ prompt: `Banner publicitário vertical 9:16 de qualidade profissional, mostrando SOMENTE os mesmos produtos da imagem de referência (não invente produto nem modelo novo), da mesma marca, com layout DIFERENTE dela: ${looks[i % looks.length]}. Textos curtos e sem erros de português.${plan.legenda ? ` Assunto: ${plan.legenda}` : ''}` }] };
        applyClientContentRules({ client, plan: fake, narracaoChoice: null });
        try {
          step(65, '🖼️ Criando as imagens da continuação do vídeo');
          const extra = withRjinoxModel(client, fake.banners[0].prompt, [references[i % references.length]]);
          let generated = await generateImage(extra.prompt, extra.referenceImages);
          // Banner com nome/telefone de vendedor (Rjinox) ou preço fica de fora.
          if (detection.enforce && !(await checkGeneratedImage(generated)).ok) return null;
          // Banner extra do vídeo longo (aparece ~8 s): conferência rápida,
          // sem refazer (refazer deixava o pedido vários minutos mais lento,
          // Alessandra 19/10). Saiu errado (pé a mais, Cristo solto, cuba
          // arredondada) = fica fora do vídeo; os outros materiais cobrem.
          if (isRjinoxClient(client)) {
            const check = await checkRjinoxCubas(generated).catch(() => ({ ok: true }));
            if (!check.ok) {
              console.log(`[auto-generate] banner extra de ${basePath} fora da regra (${check.problema}) — fica fora do vídeo`);
              return null;
            }
          }
          if (findPriceInMediaText(await readTextFromImage(generated, 'image/png').catch(() => ''))) return null;
          return generated;
        } catch (error) {
          console.error(`[auto-generate] banner extra do vídeo maior falhou em ${basePath}:`, error.message);
          return null;
        }
      }));
      extras.filter(Boolean).forEach((buf) => sources.push(buf));
      const imagePaths = [];
      for (let i = 0; i < sources.length; i++) {
        const slidePath = path.join(workDir, `continuacao-${i}.img`);
        await fs.writeFile(slidePath, sources[i]);
        imagePaths.push(slidePath);
      }
      // Intercala: imagem base primeiro, depois trechos de vídeo e imagens
      // alternados, pra variar.
      const slidePaths = [imagePaths[0]];
      const restImages = imagePaths.slice(1);
      while (restImages.length || videoClips.length) {
        if (videoClips.length) slidePaths.push(videoClips.shift());
        if (restImages.length) slidePaths.push(restImages.shift());
      }

      let musicPath = path.join(__dirname, '..', 'public', 'audio', 'musicas', musicaSegura((narracaoChoice && narracaoChoice.music) || randomMusic()));
      await fs.access(musicPath).catch(() => { musicPath = null; });
      const outPath = path.join(workDir, 'video-movimento-longo.mp4');
      step(75, '🎞️ Juntando efeitos, transições, voz e música');
      await buildMotionIntroVideo({ introPath, slidePaths, narrationWavPath, musicPath, outputPath: outPath });
      return (await ensureReelsFormat(await fs.readFile(outPath), 'video-movimento-longo.mp4')).buffer;
    };

    // Regra da voz (Franklin, 2026-10-13): o vídeo sai com UMA voz só.
    // 1º a narração do cliente (escrita, gravada ou a voz do vídeo dele) — ela
    // apaga todas as outras; 2º sem ela, a narração automática do app. O som
    // do Veo fica só como efeito: com narração do cliente ele sai inteiro, e
    // se o Veo falou alguma coisa (achado real: leu o texto do pedido do
    // Kleber em voz alta) ele também sai, pra nunca ter duas vozes.
    const removeVeoVoice = async (videoPath, dir) => {
      const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', videoPath]);
      if (!stdout.trim()) return;
      let drop = !!clientNarration || !!(narracaoChoice && narracaoChoice.narrationText);
      if (!drop) {
        try {
          const mp3Path = path.join(dir, 'veo-audio.mp3');
          await execFileAsync('ffmpeg', ['-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', mp3Path, '-loglevel', 'error']);
          const heard = await transcribeAudio(await fs.readFile(mp3Path), 'audio/mp3');
          drop = String(heard || '').replace(/[\[(][^\])]*[\])]/g, ' ').trim().split(/\s+/).filter(Boolean).length >= 3;
        } catch (error) {
          console.error(`[auto-generate] não consegui ouvir o som do Veo em ${basePath}, tirando o som por segurança:`, error.message);
          drop = true;
        }
      }
      if (!drop) return;
      const mutedPath = path.join(dir, 'movimento-sem-voz.mp4');
      await execFileAsync('ffmpeg', ['-y', '-i', videoPath, '-map', '0:v', '-c:v', 'copy', '-an', mutedPath, '-loglevel', 'error']);
      await fs.rename(mutedPath, videoPath);
    };

    const buildMotionClip = async () => {
      try {
        let base = null;
        const usableImage = imageBuffers.find((img) => !blockedFiles.has(img.name));
        const usableVideo = videoEntries.find((v) => !blockedFiles.has(v.name));
        if (usableImage) {
          base = { mimeType: usableImage.mimeType, buffer: usableImage.buffer };
        } else if (usableVideo) {
          // Quadro mais nítido e com o produto inteiro (antes era o quadro fixo
          // do meio do vídeo, que podia cair num borrão — Alessandra, 13/10).
          const frames = await extractSharpVideoFrames(await downloadBuffer(usableVideo.download_url), usableVideo.name, 5);
          if (!frames.length) throw new Error('não consegui tirar um quadro do vídeo do cliente');
          const pick = await pickBestFrame(frames.map((f) => f.buffer)).catch((error) => {
            console.error(`[auto-generate] escolha do melhor quadro falhou em ${basePath}, usando o mais nítido:`, error.message);
            return 0;
          });
          base = { mimeType: 'image/jpeg', buffer: frames[pick].buffer };
          if (isRjinoxClient(client)) {
            const fixed = await squareRjinoxCubas(base, `quadro do vídeo de ${basePath}`);
            if (fixed) base = { mimeType: 'image/png', buffer: fixed };
          }
        } else if (bannerBuffer) {
          base = { mimeType: 'image/png', buffer: bannerBuffer };
        } else {
          const tema = clientTyped.join(' ') || plan.legenda || 'o negócio do cliente';
          const basePrompt = `Foto realista, vertical 9:16, de qualidade profissional, SEM nenhum texto escrito, mostrando: ${tema}${isRjinoxClient(client) ? ` ${RJINOX_PRODUCT_RULES}` : ''}`;
          const baseGen = withRjinoxModel(client, basePrompt, []);
          step(30, '🖼️ Preparando a imagem que vai ganhar movimento');
          let baseBuf = await generateImage(baseGen.prompt, baseGen.referenceImages);
          if (isRjinoxClient(client)) {
            // Imagem base errada: melhor a última tentativa do que ficar sem vídeo.
            baseBuf = (await fixRjinoxCubas(baseBuf, baseGen.prompt, baseGen.referenceImages, `imagem base de ${basePath}`)) || baseBuf;
          }
          base = { mimeType: 'image/png', buffer: baseBuf };
        }
        const pedidoTexto = clientTyped.join(' ').trim();
        const prompt = [
          `Vídeo promocional vertical de ${motionSeconds} segundos, com movimento real e natural a partir desta imagem, mantendo o mesmo produto, lugar e cores.`,
          pedidoTexto ? `Movimento pedido pelo cliente (vale só para a imagem, NÃO é texto para ser falado): ${pedidoTexto}` : `Dê vida à cena com um movimento natural e chamativo.${plan.legenda ? ` Contexto: ${plan.legenda}` : ''}`,
          'Movimento de câmera suave, aparência profissional de propaganda.',
          'Não escreva nenhum texto, legenda, preço, telefone, site ou logotipo novo na tela.',
          // Achado real 2026-10-13 (Kleber): o Veo leu o texto do pedido em voz
          // alta na abertura e ficaram duas vozes junto com a narração do app.
          'Áudio: somente efeitos sonoros e som ambiente. SEM nenhuma voz, fala, narração, locução, diálogo ou canto — a narração é colocada depois, separada.',
          ...(isRjinoxClient(client) ? [RJINOX_PRODUCT_RULES, RJINOX_MOTION_RULES] : []),
        ].join(' ');
        const rawPath = path.join(workDir, 'movimento-raw.mp4');
        step(35, '🎬 Dando movimento à imagem (a parte mais demorada, 1 a 2 minutos)');
        const motionImage = { mimeType: base.mimeType, base64: base.buffer.toString('base64') };
        let motionBuffer = await generateMotionVideo({ prompt, image: motionImage, seconds: motionSeconds });
        // RJ Inox (Franklin, 2026-10-26): o vídeo também passa pela conferência
        // da cuba — 3 quadros (início, meio, fim). Canto arredondado = refaz uma
        // vez; se repetir, o erro joga o pedido pro vídeo sem movimento (cota
        // devolvida), pra cuba redonda nunca chegar na aprovação.
        if (isRjinoxClient(client)) {
          const roundedFrame = async (buffer) => {
            for (const fraction of [0.15, 0.5, 0.9]) {
              const frame = await extractVideoFrame(buffer, 'movimento.mp4', fraction);
              const check = await checkRjinoxCubas(frame, 'image/jpeg').catch(() => ({ ok: true }));
              if (check.cantoArredondado) return check.problema || 'cuba de canto arredondado';
            }
            return null;
          };
          let problema = await roundedFrame(motionBuffer);
          if (problema) {
            console.error(`[auto-generate] vídeo em movimento RJ Inox com cuba errada em ${basePath} (${problema}) — refazendo`);
            step(42, '🎬 Refazendo o movimento pra cuba sair com canto reto');
            motionBuffer = await generateMotionVideo({ prompt, image: motionImage, seconds: motionSeconds });
            problema = await roundedFrame(motionBuffer);
            if (problema) throw new Error(`cuba saiu arredondada no vídeo em movimento duas vezes (${problema})`);
          }
        }
        await fs.writeFile(rawPath, motionBuffer);
        step(50, '✨ Movimento pronto! Montando o resto do vídeo');
        await removeVeoVoice(rawPath, workDir);
        if (narracaoChoice && narracaoChoice.motionExtend) {
          const extended = await buildExtendedFromIntro({ introPath: rawPath, base, pedidoTexto }).catch((error) => {
            // A abertura já foi paga: se a continuação falhar, entrega pelo
            // menos os 8 s, como no vídeo em movimento normal.
            console.error(`[auto-generate] vídeo maior a partir da abertura falhou em ${basePath}, entregando só os 8 s:`, error.message);
            return null;
          });
          if (extended) return extended;
        }
        let workPath = rawPath;

        // Vídeo criado sempre com música (regra de 2026-09-25): a escolhida,
        // senão uma sorteada — por baixo do som que o próprio Veo gera.
        const musicCandidate = path.join(__dirname, '..', 'public', 'audio', 'musicas', musicaSegura((narracaoChoice && narracaoChoice.music) || randomMusic()));
        try {
          await fs.access(musicCandidate);
          const mixedPath = path.join(workDir, 'movimento-musica.mp4');
          await mixMusicUnderVideo(workPath, musicCandidate, mixedPath);
          workPath = mixedPath;
        } catch (error) {
          console.error(`[auto-generate] música no vídeo em movimento falhou em ${basePath}:`, error.message);
        }

        // Narração só se o cliente gravou a dele ou escolheu uma voz. Texto
        // encurtado pra caber em 8 s (~20 palavras) — o que passar é cortado.
        step(80, '🔊 Colocando o áudio no vídeo');
        if (clientNarration) {
          workPath = await narrateOverWithClient(workPath, workDir).catch((error) => {
            console.error(`[auto-generate] voz do cliente sobre o vídeo em movimento falhou em ${basePath}:`, error.message);
            return workPath;
          });
        } else if (narracaoChoice && narracaoChoice.voice) {
          const fullText = narracaoChoice.narrationText || plan.narrationText || plan.legenda || '';
          workPath = await narrateIfVoiceChosen({
            narracaoChoice: { ...narracaoChoice, narrationText: shortenForSeconds(fullText, motionSeconds) },
            plan,
            videoPath: workPath,
            workDir,
            label: basePath,
          });
        }
        return (await ensureReelsFormat(await fs.readFile(workPath), 'video-movimento.mp4')).buffer;
      } catch (error) {
        console.error(`[auto-generate] vídeo em movimento falhou em ${basePath}, usando o vídeo sem movimento:`, error.message);
        motionFallback = error.message;
        if (user) {
          refundMotion(user, motionSeconds);
          await saveUsers(users).catch((e) => console.error('[auto-generate] devolver cota de movimento falhou:', e.message));
        }
        return null;
      }
    };

    // Dica 1.2: abertura de 8 s feita da própria foto (zoom com fundo
    // desfocado, de graça, no lugar do Veo) + a mesma continuação do vídeo
    // longo (buildExtendedFromIntro). Falhou = cai no slideshow de sempre.
    const buildCheapLongVideo = async () => {
      try {
        const photo = imageBuffers.find((img) => !blockedFiles.has(img.name));
        if (!photo && !bannerBuffer) return null;
        const first = photo ? photo.buffer : bannerBuffer;
        const photoPath = path.join(workDir, `abertura-foto${photo ? path.extname(photo.name) || '.jpg' : '.png'}`);
        await fs.writeFile(photoPath, first);
        const introPath = path.join(workDir, 'abertura-barata.mp4');
        await execFileAsync('ffmpeg', [
          '-y', '-loop', '1', '-framerate', '30', '-t', '8', '-i', photoPath,
          '-filter_complex',
          '[0:v]split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bg];' +
            '[b]scale=1080:1920:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,' +
            "scale=1350:2400,zoompan=z='1+0.08*(on/240)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=240:s=1080x1920:fps=30,setsar=1,format=yuv420p[v]",
          '-map', '[v]', '-t', '8', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
          introPath, '-loglevel', 'error',
        ], { maxBuffer: 10 * 1024 * 1024 });
        // A continuação começa pelo banner (a foto já abriu o vídeo).
        const base = bannerBuffer ? { mimeType: 'image/png', buffer: bannerBuffer } : { mimeType: photo.mimeType, buffer: photo.buffer };
        return await buildExtendedFromIntro({ introPath, base, pedidoTexto: '' });
      } catch (error) {
        console.error(`[auto-generate] vídeo da dica 1.2 falhou em ${basePath}, usando o slideshow de sempre:`, error.message);
        return null;
      }
    };

    let videoBuffer = null;
    // O cliente mandou o vídeo dele pra ser publicado, mas ele tem nome/telefone
    // de vendedor (Rjinox) — não publica, e também não troca por um vídeo
    // gerado do zero (ele pediu ESSE vídeo).
    const originalVideoBlocked = plan.useOriginalVideo && videoEntries.length > 0 && blockedFiles.has(videoEntries[0].name);
    if (allowVideo && originalVideoBlocked) {
      // sem vídeo neste pedido — o bloqueio já está em `blocks`
    } else if (allowVideo && plan.useOriginalVideo && videoEntries.length > 0) {
      // O cliente já mandou o vídeo real e quer ESSE vídeo publicado
      // (editado/consertado), não um vídeo novo gerado a partir de imagens
      // — achado real 2026-09-16: substituir o vídeo do cliente por um
      // slideshow genérico quando ele só pediu pra tirar o tremido do
      // vídeo dele é exatamente o tipo de resultado que não serve (ver
      // memória do dia). Narração falada não se aplica aqui (o vídeo já
      // tem áudio próprio) — só estabilização e/ou música de fundo, os
      // dois opcionais e só quando pedidos.
      const workBuffer = await downloadBuffer(videoEntries[0].download_url);
      let workPath = path.join(workDir, `original-${videoEntries[0].name}`);
      await fs.writeFile(workPath, workBuffer);

      if (plan.stabilizeVideo) {
        try {
          const stabPath = path.join(workDir, 'stabilized.mp4');
          await stabilizeVideo(workPath, stabPath);
          workPath = stabPath;
        } catch (error) {
          // Estabilização é melhoria, não crítica — se o ffmpeg falhar por
          // qualquer motivo, publica o vídeo original em vez de derrubar o
          // pedido inteiro (banner incluído).
          console.error(`[auto-generate] estabilização falhou pra ${basePath}:`, error.message);
        }
      }

      // Voz tirada deste mesmo vídeo ("usar a voz do meu vídeo"): ele já tem a fala.
      workPath = clientNarration && clientNarration.fromVideo
        ? workPath
        : clientNarration
        ? await narrateOverWithClient(workPath, workDir).catch((error) => {
          console.error(`[auto-generate] voz do cliente sobre o vídeo falhou em ${basePath}:`, error.message);
          return workPath;
        })
        : await narrateIfVoiceChosen({ narracaoChoice, plan, videoPath: workPath, workDir, label: basePath });

      // Música depois da narração (senão a narração abaixa a música junto
      // com o fundo e ela some — Jaqueline, 2026-10-27).
      if (narracaoChoice && narracaoChoice.music) {
        const candidate = path.join(__dirname, '..', 'public', 'audio', 'musicas', musicaSegura(narracaoChoice.music));
        try {
          await fs.access(candidate);
          const mixedPath = path.join(workDir, 'video-com-musica.mp4');
          await mixMusicUnderVideo(workPath, candidate, mixedPath);
          workPath = mixedPath;
        } catch (error) {
          // Música não encontrada ou mixagem falhou — segue sem ela, não
          // trava o pedido inteiro por isso.
          console.error(`[auto-generate] mixagem de música falhou pra ${basePath}:`, error.message);
        }
      }

      videoBuffer = (await ensureReelsFormat(await fs.readFile(workPath), videoEntries[0].name)).buffer;
    } else if (allowVideo && motionRequested && motionAllowed && (videoBuffer = await buildMotionClip())) {
      // Vídeo em movimento pronto (buildMotionClip acima).
    } else if (allowVideo && autoVideo && (videoBuffer = await buildCheapLongVideo())) {
      // Vídeo barato da dica 1.2 pronto (buildCheapLongVideo acima).
    } else if (allowVideo) {
      // Achado real 2026-09-16: quando o plano não produzia texto de
      // narração (ex: cliente pediu pra manter a voz original, mas o vídeo
      // anexado ficou de fora por algum motivo e caiu aqui em vez do
      // caminho useOriginalVideo acima), o pedido inteiro falhava
      // (failed_permanent) mesmo já tendo tudo que precisava pra pelo
      // menos publicar alguma coisa. Nunca mais travar o pedido inteiro só
      // por falta de texto de narração — cai pro texto da legenda (sempre
      // presente) como narração de segurança.
      let narrationWavBuffer;
      if (clientNarration) {
        // Voz do próprio cliente, gravada no app — no lugar da voz de IA.
        narrationWavBuffer = clientNarration.wavBuffer;
      } else if (noVoice) {
        narrationWavBuffer = await silentWavBuffer(Math.min(30, Math.max(8, (imageBuffers.length + 1) * 4)), workDir);
      } else {
        const narrationText = (narracaoChoice && narracaoChoice.narrationText) || plan.narrationText || plan.legenda;
        if (!narrationText) {
          throw new Error('Plano pediu vídeo mas não produziu nem narração nem legenda pra usar como texto');
        }
        const voice = (narracaoChoice && narracaoChoice.voice) || autoVoice;
        step(55, '🎙️ Gravando a voz da narração');
        narrationWavBuffer = await generateTts(narrationText, voice);
      }
      const narrationWavPath = path.join(workDir, 'narracao.wav');
      await fs.writeFile(narrationWavPath, narrationWavBuffer);

      // Slides: primeiro banner gerado (se houver) + fotos escolhidas pelo
      // plano (imagesToUse), padronizadas pro canvas 1080x1920.
      const usedAsReference = new Set(bannerSpecs.map((b) => b.referenceImageIndex).filter((i) => typeof i === 'number'));
      const slideSources = [];
      // 5ª dica: original e banner alternados (original 1, banner 1,
      // original 2, banner 2...).
      if (autoCarousel) {
        imageBuffers.forEach((img, i) => {
          if (!blockedFiles.has(img.name)) slideSources.push({ name: img.name, buffer: img.buffer });
          if (bannerBuffers[i]) slideSources.push({ name: `banner${i + 1}.png`, buffer: bannerBuffers[i] });
        });
      } else if (bannerBuffer) slideSources.push({ name: 'banner1.png', buffer: bannerBuffer });
      const useIndexes = !autoCarousel && Array.isArray(plan.imagesToUse) ? plan.imagesToUse : [];
      for (const idx of useIndexes) {
        const img = imageBuffers[idx];
        if (img && !blockedFiles.has(img.name) && !(bannerBuffer && usedAsReference.has(idx))) {
          slideSources.push({ name: img.name, buffer: img.buffer });
        }
      }
      if (slideSources.length === 0) {
        // Nada selecionado pelo plano — usa todas as imagens anexadas como
        // fallback (menos as barradas por nome/telefone de vendedor), nunca
        // monta vídeo sem nenhum slide.
        imageBuffers.filter((img) => !blockedFiles.has(img.name)).forEach((img) => slideSources.push({ name: img.name, buffer: img.buffer }));
      }
      if (slideSources.length === 0) {
        // Todas as fotos foram barradas e nenhum banner saiu — sem slide não
        // há vídeo; o bloqueio explica o motivo.
        throw Object.assign(new Error('sem slide disponível pro vídeo'), { noSlides: true });
      }

      const slidePaths = [];
      for (let i = 0; i < slideSources.length; i++) {
        const rawPath = path.join(workDir, `raw-${i}-${slideSources[i].name}`);
        await fs.writeFile(rawPath, slideSources[i].buffer);
        if (autoCarousel) {
          // O vídeo com transições já encaixa cada imagem com fundo desfocado.
          slidePaths.push(rawPath);
          continue;
        }
        const stdPath = path.join(workDir, `slide-${i}.png`);
        await standardizeToCanvas(rawPath, stdPath);
        slidePaths.push(stdPath);
      }

      // Vídeo criado sempre com música: a escolhida pelo cliente, senão uma
      // sorteada (Franklin, 2026-09-25).
      let musicPath = null;
      const musicName = (narracaoChoice && narracaoChoice.music) || randomMusic();
      const musicCandidate = path.join(__dirname, '..', 'public', 'audio', 'musicas', musicaSegura(musicName));
      try {
        await fs.access(musicCandidate);
        musicPath = musicCandidate;
      } catch {
        musicPath = null;
      }

      const videoOutPath = path.join(workDir, 'video-final.mp4');
      step(70, '🎞️ Juntando imagens, transições, voz e música');
      if (autoCarousel) {
        try {
          await buildTransitionSlideshow({ slidePaths, narrationWavPath, musicPath, outputPath: videoOutPath });
        } catch (error) {
          // Transições são o extra; se o ffmpeg falhar, faz o vídeo simples.
          console.error(`[auto-generate] vídeo com transições falhou em ${basePath}, usando o simples:`, error.message);
          const stdPaths = [];
          for (let i = 0; i < slidePaths.length; i++) {
            const stdPath = path.join(workDir, `slide-std-${i}.png`);
            await standardizeToCanvas(slidePaths[i], stdPath);
            stdPaths.push(stdPath);
          }
          await buildNarratedSlideshow({ slidePaths: stdPaths, narrationWavPath, musicPath, outputPath: videoOutPath });
        }
      } else {
        await buildNarratedSlideshow({ slidePaths, narrationWavPath, musicPath, outputPath: videoOutPath });
      }
      videoBuffer = await fs.readFile(videoOutPath);
    }

    let bannersUploaded = 0;
    for (let i = 0; i < bannerBuffers.length; i++) {
      if (!bannerBuffers[i]) continue;
      // Banner só do vídeo não sai como foto (a não ser que o do post tenha falhado).
      if (i === videoBannerIndex && bannerBuffers.some((b, j) => b && j !== videoBannerIndex)) continue;
      bannersUploaded += 1;
      const filename = bannerBuffers.length > 1 ? `banner${i + 1}.png` : 'banner1.png';
      await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename, buffer: bannerBuffers[i] });
    }
    if (videoBuffer) {
      step(92, '📁 Guardando nas suas criações');
      await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename: 'video-final.mp4', buffer: videoBuffer });
    }

    // Além do que a IA gerou, sobe também as mídias ORIGINAIS que o cliente
    // anexou como exemplo/referência pro pedido (2026-09-22, pedido do
    // Franklin: "não quero que delete a imagem e vídeo que o usuário
    // escolheu como modelo" — ele quer poder escolher, na revisão, se
    // mantém o original junto do banner/vídeo gerado, pra virar carrossel
    // com mais itens). O vídeo original só NÃO sobe de novo aqui quando ele
    // já foi enviado como video-final.mp4 acima (plan.useOriginalVideo) —
    // aí já é a mesma mídia, subir duplicado não ajuda em nada.
    const skipVideoNames = new Set(
      plan.useOriginalVideo && videoEntries.length > 0 ? [videoEntries[0].name] : []
    );
    let originalsPreserved = 0;
    for (const img of imageBuffers) {
      if (blockedFiles.has(img.name)) continue; // nome/telefone de vendedor (Rjinox) — não sobe
      await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename: img.name, buffer: img.buffer });
      originalsPreserved += 1;
    }
    for (const vid of videoEntries) {
      if (blockedFiles.has(vid.name) || skipVideoNames.has(vid.name)) continue;
      try {
        const { buffer: buf, converted } = await ensureReelsFormat(await downloadBuffer(vid.download_url), vid.name);
        await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename: reelsName(vid.name, converted), buffer: buf });
        originalsPreserved += 1;
      } catch (error) {
        // Preservar o original é um extra, não o resultado principal do
        // pedido — se o download falhar por qualquer motivo, segue sem
        // travar o pedido inteiro por causa disso.
        console.error(`[auto-generate] não consegui preservar o vídeo original ${vid.name} em ${basePath}:`, error.message);
      }
    }

    // Nada sobrou pra publicar porque tudo tinha nome/telefone de vendedor
    // (Rjinox): explica em vez de terminar sem resposta.
    if (bannersUploaded === 0 && !videoBuffer && originalsPreserved === 0 && blocks.length > 0) return blockedStatus();

    if (plan.legenda) {
      await uploadTextFile({ owner, repo, token, basePath, filename: 'legenda.txt', content: plan.legenda });
    }
    await saveLegendas({ owner, repo, token, basePath, plan });
    await saveClientNarration();

    await storiesCutsSafe({ owner, repo, token, basePath });
    await writeStatus({ owner, repo, token, basePath }, {
      status: 'done',
      mediaLimit: mediaLimitInfo,
      note: `Gerado automaticamente (pipeline síncrono no servidor). ${plan.reason || ''} (${bannersUploaded}/${bannerSpecs.length} banners pedidos, ${originalsPreserved} mídia(s) original(is) preservada(s) pra revisão)`.trim(),
      ...(motionRequested ? { motionVideo: !motionAllowed ? { ok: false, fallback: 'slideshow', error: 'limite mensal de vídeos em movimento do plano' } : motionFallback ? { ok: false, fallback: 'slideshow', error: motionFallback } : { ok: true } } : {}),
      ...(blocks.length > 0 ? { vendorBlocks: vendorBlocksInfo() } : {}),
    });

    return { result: 'done', banners: bannersUploaded, bannersRequested: bannerSpecs.length, video: !!videoBuffer, originalsPreserved };
  } catch (error) {
    if (error && error.noSlides && blocks.length > 0) return blockedStatus();
    if (autoMode) {
      // Pedido automático não fica sem nada: a criação falhou, então manda
      // pelo menos a foto e o vídeo originais pra aprovação.
      console.error(`[auto-generate] criação automática falhou em ${basePath}, publicando só os originais:`, error.message);
      try {
        for (const img of imageBuffers) {
          if (blockedFiles.has(img.name)) continue;
          await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename: img.name, buffer: img.buffer });
        }
        for (const vid of videoEntries) {
          if (blockedFiles.has(vid.name)) continue;
          const { buffer: buf, converted } = await ensureReelsFormat(await downloadBuffer(vid.download_url), vid.name);
          await uploadBinaryFile({ owner, repo, token, basePath, subfolder: 'revisao', filename: reelsName(vid.name, converted), buffer: buf });
        }
        if (plan.legenda) await uploadTextFile({ owner, repo, token, basePath, filename: 'legenda.txt', content: plan.legenda });
        await saveLegendas({ owner, repo, token, basePath, plan });
        await saveClientNarration();
        await storiesCutsSafe({ owner, repo, token, basePath });
        await writeStatus({ owner, repo, token, basePath }, { status: 'done_passthrough', note: `Criação automática falhou (${error.message}); só os originais foram pra aprovação.` });
        return { result: 'done_passthrough', fallbackFromError: error.message };
      } catch (fallbackError) {
        console.error(`[auto-generate] publicação dos originais também falhou em ${basePath}:`, fallbackError.message);
      }
    }
    await writeStatus({ owner, repo, token, basePath }, {
      status: 'failed_permanent',
      lastError: `Falha na geração: ${error.message}`,
      mediaLimit: mediaLimitInfo,
    });
    return { result: 'failed_permanent', reason: 'generation_error', error: error.message };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function saveLegendas({ owner, repo, token, basePath, plan }) {
  if (!plan.legendas || typeof plan.legendas !== 'object') return;
  const clean = {};
  for (const [net, text] of Object.entries(plan.legendas)) {
    if (typeof text === 'string' && text.trim()) clean[net] = text.trim();
  }
  if (Object.keys(clean).length === 0) return;
  try {
    await uploadTextFile({ owner, repo, token, basePath, filename: 'legendas.json', content: JSON.stringify(clean, null, 2) });
  } catch (error) {
    // Sem as variações, todas as redes usam legenda.txt — não trava o pedido.
    console.error(`[auto-generate] não consegui salvar legendas.json em ${basePath}:`, error.message);
  }
}


// Cortes pro Stories do Instagram (vídeo > 60 s), prontos pra aprovação —
// ver lib/stories-cortes.js. Erro aqui não derruba o pedido.
async function storiesCutsSafe(ctx) {
  try {
    const map = await makeStoriesCuts(ctx);
    if (map) console.log(`[auto-generate] cortes pro Stories em ${ctx.basePath}:`, Object.keys(map).join(', '));
  } catch (error) {
    console.error(`[auto-generate] cortes pro Stories falharam em ${ctx.basePath}:`, error.message);
  }
}

async function writeStatus({ owner, repo, token, basePath }, fields) {
  const content = JSON.stringify({ ...fields, completedAt: new Date().toISOString() }, null, 2);
  await putFileToGithub({
    owner, repo, token,
    path: `${basePath}/geracao-status.json`,
    message: `geração automática: status ${fields.status} — ${basePath}`,
    base64Content: Buffer.from(content, 'utf-8').toString('base64'),
  });
}

// Dispara em segundo plano, sem bloquear quem chamou (ver publish-pedido.js)
// — erros são só logados, nunca propagados pro request HTTP do cliente.
function triggerAutoGenerate({ client, pasta }) {
  processPedido({ client, pasta })
    .then((result) => {
      console.log(`[auto-generate] ${client}/${pasta}:`, JSON.stringify(result));
    })
    .catch((error) => {
      console.error(`[auto-generate] ${client}/${pasta} erro não tratado:`, error);
    });
}

// Geração ainda rodando pra esse pedido? revisao/ já existe no meio do
// caminho (fotos sobem antes do vídeo), então aprovar nessa hora publica só
// parte do conteúdo — caso real do Kleber em 2026-09-25 (aprovou 25 s antes
// do vídeo subir, só as fotos saíram). Ver approve-pedido/pending-approvals.
function isProcessing({ client, pasta }) {
  return processing.has(`${client}/${pasta}`);
}

// Retoma pedidos que morreram no meio (Franklin, 2026-10-19): a geração roda
// dentro deste processo, então todo reinício do servidor (cada atualização do
// app) matava o pedido que estava sendo criado, e nada recomeçava — o cliente
// ficava esperando pra sempre (Jaqueline, carrossel + vídeo, 19/10). Na
// subida, procura pedidos das últimas 24 h sem status final; se a revisao/
// ficou pela metade (fotos sobem antes do vídeo), apaga e refaz do zero.
const FINAL_STATUSES = ['done', 'done_passthrough', 'failed_permanent', 'blocked_vendor_identifier', 'quota_blocked_call_limit', 'quota_blocked_media_limit'];
const RESUME_WINDOW_MS = 24 * 60 * 60 * 1000;

function pedidoTime(name) {
  const m = /^app-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(name);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

async function resumeInterruptedPedidos() {
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const token = process.env.GITHUB_TOKEN;
  if (!owner || !repo || !token) return [];
  const resumed = [];
  const skills = await listGithubFolder({ owner, repo, token, path: '.claude/skills' });
  for (const skill of skills.filter((e) => e.type === 'dir')) {
    const entries = await listGithubFolder({ owner, repo, token, path: `.claude/skills/${skill.name}` });
    for (const e of entries) {
      const t = e.type === 'dir' ? pedidoTime(e.name) : null;
      if (!t || Date.now() - t > RESUME_WINDOW_MS) continue;
      const client = skill.name;
      const pasta = e.name;
      if (isProcessing({ client, pasta })) continue;
      const basePath = `.claude/skills/${client}/${pasta}`;
      try {
        const root = await listGithubFolder({ owner, repo, token, path: basePath });
        if (!root.some((f) => f.name === 'instrucoes.txt')) continue;
        const statusEntry = root.find((f) => f.name === 'geracao-status.json');
        if (statusEntry) {
          let status = null;
          try { status = JSON.parse((await downloadBuffer(statusEntry.download_url)).toString('utf-8')).status; } catch {}
          if (FINAL_STATUSES.includes(status)) continue;
        }
        if (root.some((f) => f.type === 'dir' && f.name === 'revisao')) {
          const revisao = await listGithubFolder({ owner, repo, token, path: `${basePath}/revisao` });
          if (revisao.some((f) => f.name.toUpperCase() === 'APROVADO.TXT')) continue;
          // Um de cada vez (em paralelo o GitHub recusa com 409).
          for (const f of revisao.filter((x) => x.type === 'file')) {
            await deleteFileFromGithub({ owner, repo, token, path: `${basePath}/revisao/${f.name}`, message: `retoma pedido interrompido: limpa ${basePath}/revisao/${f.name}` });
          }
        }
        triggerAutoGenerate({ client, pasta });
        resumed.push(`${client}/${pasta}`);
      } catch (error) {
        console.error(`[auto-generate] não consegui retomar ${basePath}:`, error.message);
      }
    }
  }
  return resumed;
}

module.exports = { processPedido, triggerAutoGenerate, isProcessing, getProgress, resumeInterruptedPedidos };
