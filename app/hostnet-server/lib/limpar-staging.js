// Faxina das cópias de segurança de anexos esquecidos (Franklin, 30/11/2026).
//
// Quando o cliente escolhe uma foto/vídeo, routes/stage-attachment.js já sobe
// uma cópia pra .claude/skills/<cliente>/_staging/ (pra sobreviver ao app
// fechar antes do Publicar). Ao publicar, lib/publish-pedido.js apaga essas
// cópias. Mas se o cliente escolhe a foto e NUNCA publica, a cópia ficava lá
// pra sempre. Aqui apaga as que têm mais de 7 dias e tira a mensagem de anexo
// correspondente do chatHistory (senão ficaria imagem quebrada na tela).
//
// A idade vem do nome do arquivo: stage-attachment grava `${Date.now()}-nome`.
const { listGithubFolder, deleteFileFromGithub } = require('./github');
const { loadUsers, saveUsers } = require('./users');

const DIAS = 7;

async function limparStagingAntigo({ dias = DIAS } = {}) {
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const token = process.env.GITHUB_TOKEN;
  if (!owner || !repo || !token) return { erro: 'sem configuração do GitHub' };

  const limite = Date.now() - dias * 24 * 60 * 60 * 1000;
  const pastas = (await listGithubFolder({ owner, repo, token, path: '.claude/skills' }))
    .filter((item) => item.type === 'dir');

  const apagados = [];
  for (const pasta of pastas) {
    const stagingPath = `.claude/skills/${pasta.name}/_staging`;
    let arquivos;
    try {
      arquivos = await listGithubFolder({ owner, repo, token, path: stagingPath });
    } catch {
      continue;
    }
    for (const arq of arquivos) {
      if (arq.type !== 'file') continue;
      const ts = Number((arq.name.match(/^(\d{13})-/) || [])[1]);
      if (!ts || ts > limite) continue; // sem data no nome ou ainda novo: deixa
      // Um de cada vez: em paralelo o GitHub recusa (409), ver publish-pedido.js.
      try {
        await deleteFileFromGithub({ owner, repo, token, path: arq.path, message: `staging: faxina ${dias}d ${arq.path}` });
        apagados.push(arq.path);
      } catch {
        // tenta de novo na próxima faxina
      }
    }
  }

  if (apagados.length) {
    const users = await loadUsers();
    let mudou = false;
    for (const user of users) {
      if (!Array.isArray(user.chatHistory)) continue;
      const antes = user.chatHistory.length;
      user.chatHistory = user.chatHistory
        .map((m) => {
          if (m.type !== 'attachment' || !Array.isArray(m.media)) return m;
          const media = m.media.filter((item) => !item.stagedPath || !apagados.includes(item.stagedPath));
          if (media.length !== m.media.length) mudou = true;
          return media.length > 0 ? { ...m, media } : null;
        })
        .filter(Boolean);
      if (user.chatHistory.length !== antes) mudou = true;
    }
    if (mudou) await saveUsers(users);
  }

  return { apagados: apagados.length, arquivos: apagados };
}

module.exports = { limparStagingAntigo };
