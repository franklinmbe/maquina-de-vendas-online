// Postagem rápida dentro do app da Academia VIP Saúde (Franklin, 15/12/2026:
// "eu quero o mesmo dashboard, a mesma tela que a gente usa lá no Máquina de Vendas").
// O app da academia abre esta mesma página (/?academia=1#postar) na janela dele.
// A tela é a MESMA do Publicar agora daqui; só muda o destino: ao publicar, a foto/vídeo
// vai pro app da academia, que confere (filtro) e posta nas redes dela.
// Quem fala com a academia é a janela de fora (postMessage), então não precisa de login aqui.
(function () {
  if (!window.MVO_ACADEMIA) return;
  var ACADEMIA = 'https://academiavipsaude.com.br';
  var enviando = false;
  // veio da Fábrica de Conteúdo (29/12/2026): o voltar devolve pra ela; senão fecha a janela da academia
  function fechar() { if (/\/fabrica-de-conteudo/.test(document.referrer)) location.href = '/fabrica-de-conteudo.html?academia=1#postagem'; else parent.postMessage('mvo-fechar', '*'); }
  function aviso(t) { try { log(t); } catch (e) { var s = document.getElementById('composer-inline-status'); if (s) { s.hidden = false; s.textContent = t; } } }

  // abre direto a tela de Publicar agora
  var v = document.getElementById('vitrine-ov'); if (v) v.classList.add('hide');
  try { openReviewOverlay(); } catch (e) {}

  // voltar (‹) fecha a janela da academia
  var back = document.getElementById('review-back-btn');
  if (back) back.addEventListener('click', function (ev) { ev.stopImmediatePropagation(); ev.preventDefault(); fechar(); }, true);

  // autorização de imagem (obrigatória pra postar nas redes da academia), logo acima do Publicar
  var send = document.getElementById('composer-send-btn');
  if (send && !document.getElementById('acad-aut')) {
    var box = document.createElement('label');
    box.id = 'acad-aut-box';
    box.setAttribute('style', 'display:flex;gap:10px;align-items:flex-start;margin:12px 0;padding:12px 14px;border:2px solid var(--green);border-radius:14px;background:rgba(53,208,127,0.10);font-size:.92rem;line-height:1.35;cursor:pointer');
    box.innerHTML = '<input type="checkbox" id="acad-aut" style="width:22px;height:22px;flex:0 0 auto;accent-color:var(--green);margin-top:1px">' +
      '<span>Autorizo a <b>Academia VIP Saúde</b> a postar esta foto ou vídeo nas redes dela, com o meu nome.</span>';
    send.parentNode.insertBefore(box, send);
  }

  // redes: as da academia (vêm da janela de fora), já marcadas
  function pintarRedes(redes) {
    var row = document.getElementById('composer-networks'); if (!row) return;
    var B = (typeof COMPOSER_PLATFORM_BADGES !== 'undefined') ? COMPOSER_PLATFORM_BADGES : {};
    row.innerHTML = (redes || []).map(function (r) {
      var b = B[r.platform] || {};
      var inner = r.avatarUrl ? '<img src="' + r.avatarUrl + '" alt="" />' : String(r.name || '?').charAt(0).toUpperCase();
      return '<div class="composer-network-avatar" data-platform="' + r.platform + '" data-name="' + String(r.name).replace(/"/g, '&quot;') + '" data-client="academia" title="' + String(r.name).replace(/"/g, '&quot;') + '"' +
        (r.avatarUrl ? '' : ' style="background:' + (b.color || 'var(--border)') + ';color:#fff"') + '>' + inner +
        '<span class="composer-network-badge" style="background:' + (b.color || 'var(--border)') + '">' + (b.svg || '') + '</span></div>';
    }).join('');
    row.querySelectorAll('.composer-network-avatar').forEach(function (el) {
      // regra do Franklin: toda postagem de aluno vai pra TODAS as redes da academia (não desmarca)
      el.addEventListener('click', function () { aviso('Toda postagem vai pras redes da Academia VIP Saúde: Instagram e Facebook.'); });
    });
    try { renderFormatNetworkPanels(); } catch (e) {}
  }

  function formatos() {
    var f = []; document.querySelectorAll('#format-picker-row .format-pill.selected').forEach(function (p) { f.push(p.dataset.format); }); return f;
  }
  function redesMarcadas() {
    var r = []; document.querySelectorAll('#composer-networks .composer-network-avatar:not(.deselected)').forEach(function (el) { r.push(el.dataset.platform); }); return r;
  }

  // Publicar agora: entrega pra academia (antes do envio normal, que precisa de login)
  document.addEventListener('submit', function (ev) {
    if (!ev.target || ev.target.id !== 'upload-form') return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    if (enviando) return;
    var arquivos = [].concat(typeof selectedImages !== 'undefined' ? selectedImages : [], typeof selectedVideos !== 'undefined' ? selectedVideos : []);
    if (!arquivos.length) { aviso('Anexe a foto ou o vídeo que vai postar nos botões Imagem, Foto ou Vídeo.'); return; }
    var redes = redesMarcadas();
    if (!redes.length) { aviso('Marque pelo menos uma rede lá em cima.'); return; }
    var fm = formatos();
    if (!fm.length) { aviso('Marque pelo menos um formato (Post, Reels, Carrossel ou Stories).'); return; }
    var aut = document.getElementById('acad-aut');
    if (aut && !aut.checked) { aviso('Marque a autorização pra postar nas redes da academia.'); document.getElementById('acad-aut-box').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    var texto = [typeof postingText !== 'undefined' ? postingText : '', (document.getElementById('creative-chat-input') || {}).value || ''].map(function (s) { return String(s).trim(); }).filter(Boolean).join('\n');
    enviando = true; if (send) send.disabled = true;
    aviso('Enviando pra academia... ⏳');
    parent.postMessage({ t: 'academia-postar', arquivos: arquivos, texto: texto, formatos: fm, redes: redes }, ACADEMIA);
  }, true);

  addEventListener('message', function (ev) {
    if (ev.origin !== ACADEMIA || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.t === 'academia-config') pintarRedes(ev.data.redes);
    if (ev.data.t === 'academia-resultado') {
      enviando = false; if (send) send.disabled = false;
      aviso(ev.data.texto || (ev.data.ok ? 'Enviado ✅' : 'Não deu pra enviar. Tente de novo.'));
      if (ev.data.ok) setTimeout(function () { location.reload(); }, 3500); // tela limpa pra próxima postagem
    }
  });
  parent.postMessage({ t: 'academia-pronto' }, ACADEMIA);
})();
