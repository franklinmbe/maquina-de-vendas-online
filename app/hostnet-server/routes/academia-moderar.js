// Conferência das postagens dos alunos da Academia VIP Saúde (Franklin, 2026-12-15).
// O servidor da academia (nunca o navegador) manda a foto ou o vídeo + o texto,
// com a mesma chave da ponte academia-sso. A IA diz se pode ir pras redes da
// academia: pode esporte, cultura, lazer, treino, alimentação e suplemento legal;
// não pode conteúdo sexual/pornográfico nem droga ilícita.
//   POST multipart { arquivo, legenda }  → { liberado, motivo }
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { moderateAcademiaPost } = require('../lib/gemini');
const { extractSharpVideoFrames } = require('../lib/media-pipeline');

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
  const f = req.file;
  const legenda = String((req.body || {}).legenda || '');
  if (!f || !f.buffer || !f.buffer.length) return res.status(400).json({ error: 'Falta o arquivo' });
  try {
    let images;
    if (String(f.mimetype || '').startsWith('video/')) {
      const frames = await extractSharpVideoFrames(f.buffer, f.originalname || 'video.mp4', 6);
      images = frames.map((x) => ({ buffer: x.buffer, mimeType: 'image/jpeg' }));
      if (!images.length) return res.status(500).json({ error: 'Não consegui ler o vídeo' });
    } else {
      images = [{ buffer: f.buffer, mimeType: f.mimetype || 'image/jpeg' }];
    }
    const r = await moderateAcademiaPost(images, legenda);
    return res.json(r);
  } catch (e) {
    console.error('academia-moderar:', e.message);
    return res.status(500).json({ error: e.message });
  }
};
