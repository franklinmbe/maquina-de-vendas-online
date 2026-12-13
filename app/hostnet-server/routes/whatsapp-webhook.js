const { loadUsers } = require('../lib/users');
const { decryptToken } = require('../lib/token-crypto');
const { findUserByPhoneNumberId } = require('../lib/saas-tenant');
const { sendMessage, extractInboundMessage } = require('../lib/whatsapp');
const { buildReply } = require('../lib/whatsapp-agent');
const crypto = require('crypto');
const Atendente = require('../lib/atendente');
const Conexao = require('../lib/whatsapp-conexao');

function assinaturaValida(req) {
  const segredo = Conexao.segredo();
  const recebida = String(req.headers['x-hub-signature-256'] || '');
  if (!segredo || !req.rawBody || !recebida) return false;
  const esperada = `sha256=${crypto.createHmac('sha256', segredo).update(req.rawBody).digest('hex')}`;
  const a = Buffer.from(recebida);
  const b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Endpoint único do webhook do WhatsApp Cloud API (Meta) — atende TODOS os
// tenants do "Aplicativo SaaS" (ver CLAUDE.md), porque cada mensagem chega
// já identificando o phone_number_id de quem recebeu. Registrado uma única
// vez no painel do app Meta (Configuração → Webhooks), não por cliente.
module.exports = async function handler(req, res) {
  if (req.method === 'GET') {
    // Handshake de verificação exigido pelo Meta ao cadastrar essa URL —
    // acontece uma vez só, não a cada mensagem.
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (
      mode === 'subscribe' &&
      token &&
      Conexao.verifyToken() &&
      token === Conexao.verifyToken()
    ) {
      res.status(200).send(challenge);
      return;
    }
    res.status(403).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  // O Meta espera 200 rápido e reenvia a mesma mensagem várias vezes se não
  // receber a tempo — responde logo e processa depois, sem bloquear o Meta
  // esperando a gente terminar.
  res.status(200).end();

  try {
    // Atendente de WhatsApp com IA: só aceita o que vier assinado pela Meta.
    if (Atendente.temEmpresaNoPayload(req.body)) {
      if (assinaturaValida(req)) await Atendente.processarWebhook(req.body);
      else console.error('[atendente] webhook recusado: assinatura inválida ou WHATSAPP_APP_SECRET ausente');
      return;
    }

    const inbound = extractInboundMessage(req.body);
    if (!inbound || !inbound.text) return;

    const users = await loadUsers();
    const user = findUserByPhoneNumberId(users, inbound.phoneNumberId);
    if (!user || !user.saasApp || !user.saasApp.whatsapp) return;

    const { accessToken, escalationPhone } = user.saasApp.whatsapp;
    const reply = buildReply(user.client, inbound.from);

    let text = reply.text;
    if (reply.escalate && escalationPhone) {
      text += `\n\nSe for urgente, chame direto: ${escalationPhone}`;
    }

    await sendMessage({
      phoneNumberId: inbound.phoneNumberId,
      accessToken: decryptToken(accessToken),
      to: inbound.from,
      text,
    });
  } catch {
    // Falha aqui não pode derrubar o servidor nem disparar retry automático
    // (evita loop de reenvio) — só essa mensagem específica fica sem resposta.
  }
};
