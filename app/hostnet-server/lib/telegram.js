const API_BASE = 'https://api.telegram.org';

function getBotToken() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN não configurado');
  return token;
}

async function callApi(method, params) {
  const token = getBotToken();
  const response = await fetch(`${API_BASE}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const body = await response.json();
  if (!body.ok) {
    throw new Error(`Telegram recusou (${method}): ${body.description || 'erro desconhecido'}`);
  }
  return body.result;
}

let cachedBotId = null;
async function getBotId() {
  if (cachedBotId) return cachedBotId;
  const me = await callApi('getMe', {});
  cachedBotId = me.id;
  return cachedBotId;
}

// Telegram não usa OAuth: o cliente precisa adicionar o bot como
// administrador do canal/grupo dele por fora, e a gente só confirma isso
// aqui (equivalente a "autorizar" nas outras redes) antes de salvar a
// conexão.
async function verifyBotIsAdmin(chatUsername) {
  const chat = await callApi('getChat', { chat_id: chatUsername });
  const botId = await getBotId();
  const member = await callApi('getChatMember', { chat_id: chatUsername, user_id: botId });
  if (!['administrator', 'creator'].includes(member.status)) {
    throw new Error('O bot ainda não é administrador desse canal/grupo — adiciona ele como admin e tenta de novo');
  }
  return { chatId: chat.id, title: chat.title || chat.username };
}

async function sendPhoto({ chatId, photoUrl, caption }) {
  const result = await callApi('sendPhoto', { chat_id: chatId, photo: photoUrl, caption: caption || '' });
  return { messageId: result.message_id };
}

// Pelo link o Telegram só baixa vídeo de até 20 MB ("failed to get HTTP URL
// content" — Franklin, 2026-12-16, vídeo de 21,8 MB). Acima disso o servidor
// baixa e manda o arquivo direto (envio direto aceita até 50 MB).
async function sendVideo({ chatId, videoUrl, caption }) {
  try {
    const result = await callApi('sendVideo', { chat_id: chatId, video: videoUrl, caption: caption || '' });
    return { messageId: result.message_id };
  } catch (error) {
    if (!/failed to get HTTP URL content|wrong file identifier|too big/i.test(error.message)) throw error;
    const file = await fetch(videoUrl);
    if (!file.ok) throw error;
    const buf = Buffer.from(await file.arrayBuffer());
    if (buf.length > 50 * 1024 * 1024) throw new Error('Vídeo maior que 50 MB: o Telegram não aceita');
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('caption', caption || '');
    form.append('supports_streaming', 'true');
    form.append('video', new Blob([buf], { type: 'video/mp4' }), 'video.mp4');
    const response = await fetch(`${API_BASE}/bot${getBotToken()}/sendVideo`, { method: 'POST', body: form });
    const body = await response.json();
    if (!body.ok) throw new Error(`Telegram recusou (sendVideo): ${body.description || 'erro desconhecido'}`);
    return { messageId: body.result.message_id };
  }
}

module.exports = { verifyBotIsAdmin, sendPhoto, sendVideo };
