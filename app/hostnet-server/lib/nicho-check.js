// Conferência de nicho antes de publicar (Franklin, 28/11/2026): ele postou
// logado na Aline (RJ Inox) e apertou sem querer num vídeo de outra coisa
// (manifestação na rua). Agora, pra RJ Inox, a geração confere se as fotos/o
// vídeo têm a ver com a fábrica (aço inox, cozinha industrial, móveis e
// equipamentos de inox). Se não tiver, grava aviso-nicho.json na pasta do
// pedido; a tela de aprovação mostra o aviso e /api/approve-pedido só publica
// se a pessoa confirmar ("postar mesmo assim").
//
// Na dúvida, deixa passar: só avisa quando é claramente de outro assunto.
// Se a conferência falhar (Gemini fora), também deixa passar — não trava postagem.
const { isRjinoxClient } = require('./client-content-rules');

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const MODEL = 'gemini-3.8-flash';
const FILE = 'aviso-nicho.json';

const NICHO_RJINOX = 'RJ Inox: fábrica de móveis e equipamentos de aço inox para cozinhas industriais e comerciais (bancadas, mesas, pias, cubas, prateleiras, estantes, armários, coifas, fogões, balcões refrigerados, carrinhos), restaurantes, padarias, lanchonetes, açougues, hospitais; também a fábrica, a equipe trabalhando, entregas, instalações, clientes usando os produtos, promoções e datas comerciais (Black Friday etc.) da RJ Inox';

async function perguntar(prompt, images) {
  const parts = [{ text: prompt }, ...images.slice(0, 4).map((img) => ({ inline_data: { mime_type: img.mimeType, data: img.base64 } }))];
  const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${GEMINI_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(45000),
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } }),
  });
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text;
  if (!text) throw new Error(`Gemini não retornou texto: ${JSON.stringify(data).slice(0, 200)}`);
  return JSON.parse(text);
}

// Retorna null (tem a ver / não conferido) ou { foraDoNicho: true, motivo, assunto }.
async function checarNicho({ client, images = [], videoAnalysis, mediaText, instructionsText }) {
  if (!isRjinoxClient(client) || !GEMINI_KEY) return null;
  if (!images.length && !videoAnalysis) return null;
  const prompt = [
    `Você confere postagens antes de irem pro Instagram/Facebook de uma empresa. O ramo da empresa é: ${NICHO_RJINOX}.`,
    'Olhe as imagens anexadas e/ou a análise do vídeo abaixo e diga se o conteúdo tem a ver com esse ramo.',
    'Só marque "temAVer": false quando for CLARAMENTE de outro assunto (política, protesto, notícia, meme, futebol, família, comida pronta sem nenhum móvel/equipamento de inox, outro tipo de empresa etc.). Na dúvida, "temAVer": true.',
    'Responda só JSON: {"temAVer": true|false, "assunto": "do que é o conteúdo, em até 8 palavras", "motivo": "frase curta em português explicando"}',
    videoAnalysis ? `\nANÁLISE DO VÍDEO:\n${String(videoAnalysis).slice(0, 4000)}` : '',
    mediaText ? `\nTEXTO LIDO NAS MÍDIAS:\n${String(mediaText).slice(0, 1500)}` : '',
    instructionsText ? `\nPEDIDO ESCRITO PELO VENDEDOR:\n${String(instructionsText).slice(0, 800)}` : '',
  ].join('\n');
  const r = await perguntar(prompt, images);
  if (!r || r.temAVer !== false) return null;
  return {
    foraDoNicho: true,
    assunto: String(r.assunto || '').slice(0, 120),
    motivo: String(r.motivo || 'O conteúdo não parece ser de aço inox / cozinha industrial.').slice(0, 300),
    conferidoEm: new Date().toISOString(),
  };
}

module.exports = { checarNicho, AVISO_NICHO_FILE: FILE };
