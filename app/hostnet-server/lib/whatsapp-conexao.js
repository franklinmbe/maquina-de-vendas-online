const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { encryptToken, decryptToken } = require('./token-crypto');

// App da Meta usado SÓ pelo Atendente de WhatsApp ("Atendente MVO"), separado
// do app que publica nas redes. A chave secreta é colada pelo próprio admin no
// painel e fica cifrada em DATA_DIR (Franklin, 2026-12-13).
const GRAPH = 'https://graph.facebook.com/v23.0';
const WEBHOOK_URL = 'https://app.maquinadevendasonline.com.br/api/whatsapp/webhook';
const CAMPOS = 'messages,smb_message_echoes,smb_app_state_sync,history,account_update';

const arquivo = () => path.join(process.env.DATA_DIR, 'whatsapp-app.json');

function lerConfig() {
  try { return JSON.parse(fs.readFileSync(arquivo(), 'utf-8')); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}
function gravarConfig(novo) {
  const c = { ...lerConfig(), ...novo };
  const tmp = `${arquivo()}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 });
  fs.renameSync(tmp, arquivo());
  return c;
}

function segredo() {
  const c = lerConfig();
  return c.appSecret ? decryptToken(c.appSecret) : process.env.WHATSAPP_APP_SECRET || '';
}
const verifyToken = () => lerConfig().verifyToken || process.env.WHATSAPP_VERIFY_TOKEN || '';

async function graph(caminho, { method = 'GET', token, params, json } = {}) {
  const url = new URL(`${GRAPH}/${caminho}`);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); } else if (params && method === 'POST') body = new URLSearchParams(params);
  else if (params) Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url, { method, headers, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`A Meta recusou: ${(j.error && (j.error.error_user_msg || j.error.message)) || r.status}`);
  return j;
}

function statusPublico() {
  const c = lerConfig();
  return { appId: c.appId || '', configId: c.configId || '', temChave: !!segredo(), webhook: !!c.webhookEm, pronto: !!(c.appId && c.configId && segredo() && c.webhookEm) };
}

// Confere a chave na Meta e já registra a "portaria" (webhook) do app.
async function salvarChave(chave) {
  const c = lerConfig();
  const s = String(chave || '').trim();
  if (!c.appId) throw new Error('O app da Meta ainda não foi configurado.');
  if (!/^[a-f0-9]{32}$/i.test(s)) throw new Error('Essa chave não parece certa. Ela tem 32 letras e números.');
  const verify = c.verifyToken || crypto.randomBytes(24).toString('hex');
  // Confere a chave antes de guardar.
  await graph(c.appId, { token: `${c.appId}|${s}`, params: { fields: 'id' } });
  gravarConfig({ appSecret: encryptToken(s), verifyToken: verify });
  await registrarWebhook();
}

async function registrarWebhook() {
  const c = lerConfig();
  await graph(`${c.appId}/subscriptions`, {
    method: 'POST',
    token: `${c.appId}|${segredo()}`,
    params: { object: 'whatsapp_business_account', callback_url: WEBHOOK_URL, verify_token: c.verifyToken, fields: CAMPOS, include_value: 'true' },
  });
  gravarConfig({ webhookEm: new Date().toISOString() });
}

// Depois da janela da Meta: troca o código pelo acesso e confere o número.
async function concluirConexao({ code, wabaId, phoneNumberId }) {
  const c = lerConfig();
  if (!statusPublico().pronto) throw new Error('A configuração do app da Meta ainda não terminou.');
  const waba = String(wabaId || '').replace(/\D/g, '');
  if (!code || !waba) throw new Error('A Meta não devolveu os dados da conexão. Tente de novo.');
  const { access_token: token } = await graph('oauth/access_token', { method: 'POST', params: { client_id: c.appId, client_secret: segredo(), code: String(code) } });
  if (!token) throw new Error('A Meta não devolveu a autorização.');
  const { data = [] } = await graph(`${waba}/phone_numbers`, { token, params: { fields: 'id,display_phone_number,verified_name,is_on_biz_app,platform_type' } });
  const n = phoneNumberId ? data.find((x) => x.id === String(phoneNumberId)) : data.length === 1 ? data[0] : null;
  if (!n) throw new Error(data.length ? 'Essa conta tem mais de um número. Não deu para saber qual ligar.' : 'A Meta não mostrou nenhum número nessa conta.');
  await graph(`${waba}/subscribed_apps`, { method: 'POST', token });
  return { accessToken: token, wabaId: waba, phoneNumberId: n.id, numero: n.display_phone_number || '', modo: n.is_on_biz_app ? 'coexistencia' : 'comum' };
}

// Pede a agenda e os números das conversas antigas (só na coexistência, uma
// vez, em até 24 h). Guardamos só os telefones, nunca o texto das conversas.
async function pedirSincronizacao({ accessToken, phoneNumberId }) {
  const avisos = [];
  for (const tipo of ['smb_app_state_sync', 'history']) {
    try {
      await graph(`${phoneNumberId}/smb_app_data`, { method: 'POST', token: accessToken, json: { messaging_product: 'whatsapp', sync_type: tipo } });
    } catch (e) {
      console.error(`[atendente] sincronização ${tipo}: ${e.message}`);
      avisos.push(tipo === 'history' ? 'conversas antigas' : 'agenda');
    }
  }
  return avisos;
}

module.exports = { lerConfig, gravarConfig, segredo, verifyToken, statusPublico, salvarChave, concluirConexao, pedirSincronizacao };
