// Montagem de vídeo "slideshow narrado" via FFmpeg, rodando dentro do
// próprio processo do servidor (ver lib/auto-generate.js) — precisa do
// binário ffmpeg instalado na imagem Docker (ver Dockerfile, `apk add
// ffmpeg`). Mesmo pipeline já documentado em
// .claude/skills/gestor-de-geracao-ia-google/SKILL.md, só que em JS/
// child_process em vez de comandos de shell numa sessão manual.
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs/promises');
const path = require('path');
const os = require('os');

const execFileAsync = promisify(execFile);

// Narração gravada pelo cliente no app (webm/m4a/ogg, Franklin 2026-09-25):
// converte pra WAV (usado no vídeo) e MP3 (tocado na revisão), no máximo 90 s
// e sem o silêncio do começo/fim.
async function prepareClientNarration(buffer, name = 'narracao-cliente.webm') {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-narr-'));
  try {
    const inPath = path.join(workDir, `in-${path.basename(name)}`);
    const wavPath = path.join(workDir, 'narracao.wav');
    const mp3Path = path.join(workDir, 'narracao.mp3');
    await fs.writeFile(inPath, buffer);
    const trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.2,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.3,areverse';
    await execFileAsync('ffmpeg', ['-y', '-i', inPath, '-t', '90', '-af', trim, '-ac', '1', '-ar', '44100', wavPath, '-loglevel', 'error']);
    await execFileAsync('ffmpeg', ['-y', '-i', wavPath, '-c:a', 'libmp3lame', '-b:a', '128k', mp3Path, '-loglevel', 'error']);
    return { wavBuffer: await fs.readFile(wavPath), mp3Buffer: await fs.readFile(mp3Path), duration: await ffprobeDuration(wavPath) };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function ffprobeDuration(filePath) {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  return parseFloat(stdout.trim());
}

async function standardizeToCanvas(inputPath, outputPath) {
  await execFileAsync('ffmpeg', [
    '-y', '-i', inputPath,
    '-vf', 'scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1',
    outputPath,
    '-loglevel', 'error',
  ]);
}

// Monta o vídeo final: slides (imagens já padronizadas) + narração + música
// de fundo em volume reduzido. slidePaths: array de caminhos de imagem
// (ordem de exibição). narrationWavPath: caminho do WAV da narração.
// musicPath: caminho do MP3 de música (opcional). outputPath: onde salvar o
// vídeo final .mp4.
async function buildNarratedSlideshow({ slidePaths, narrationWavPath, musicPath, outputPath, workDir }) {
  const dir = workDir || (await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-video-')));
  const narrationDuration = await ffprobeDuration(narrationWavPath);
  const perSlide = narrationDuration / slidePaths.length;

  const concatPath = path.join(dir, 'concat.txt');
  const lines = [];
  slidePaths.forEach((p) => {
    // ffconcat exige caminho relativo ou absoluto sem aspas problemáticas —
    // usamos caminho absoluto com forward slashes, funciona no Windows e Linux.
    const normalized = p.replace(/\\/g, '/');
    lines.push(`file '${normalized}'`);
    lines.push(`duration ${perSlide.toFixed(4)}`);
  });
  // Entrada final repetida sem duration — exigência do formato concat do
  // ffmpeg pra não cortar o último slide cedo demais.
  lines.push(`file '${slidePaths[slidePaths.length - 1].replace(/\\/g, '/')}'`);
  await fs.writeFile(concatPath, lines.join('\n') + '\n', { encoding: 'utf-8' });

  const muteVideoPath = path.join(dir, 'video-mudo.mp4');
  await execFileAsync('ffmpeg', [
    '-y', '-f', 'concat', '-safe', '0', '-i', concatPath,
    '-vf', 'fps=30,format=yuv420p',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    muteVideoPath,
    '-loglevel', 'error',
  ]);

  let audioMixPath = narrationWavPath;
  if (musicPath) {
    audioMixPath = path.join(dir, 'audio-mix.aac');
    const fadeStart = Math.max(0, narrationDuration - 2);
    await execFileAsync('ffmpeg', [
      '-y', '-i', narrationWavPath, '-i', musicPath,
      '-filter_complex',
      `[0:a]volume=1.0[a1];[1:a]volume=0.18,afade=t=out:st=${fadeStart.toFixed(2)}:d=2[a2];[a1][a2]amix=inputs=2:duration=first`,
      audioMixPath,
      '-loglevel', 'error',
    ]);
  }

  await execFileAsync('ffmpeg', [
    '-y', '-i', muteVideoPath, '-i', audioMixPath,
    '-c:v', 'copy', '-c:a', 'aac', '-shortest',
    outputPath,
    '-loglevel', 'error',
  ]);

  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

// Vídeo de slides COM transições e efeitos (Franklin, 2026-09-25, 5ª dica):
// cada slide ganha um movimento de câmera (zoom in, zoom out ou deslize) e a
// passagem de um slide pro outro usa uma transição diferente (xfade). Mesmo
// áudio do buildNarratedSlideshow (narração + música baixa). A duração total
// acompanha a narração. Se o ffmpeg falhar, quem chama cai no slideshow simples.
const XFADE_TRANSITIONS = ['fade', 'slideleft', 'circleopen', 'wipeleft', 'smoothup', 'dissolve', 'slideup', 'radial', 'smoothleft', 'circlecrop'];
const TRANSITION_SECONDS = 0.6;

async function buildTransitionSlideshow({ slidePaths, narrationWavPath, musicPath, outputPath, workDir }) {
  const dir = workDir || (await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-trans-')));
  const n = slidePaths.length;
  const narrationDuration = await ffprobeDuration(narrationWavPath);
  const total = narrationDuration + 0.8;
  const T = n > 1 ? TRANSITION_SECONDS : 0;
  const per = Math.max(T + 1.2, (total + (n - 1) * T) / n);
  const fps = 30;
  const frames = Math.ceil(per * fps);

  const args = ['-y'];
  slidePaths.forEach((p) => args.push('-framerate', String(fps), '-i', p));

  const moves = [
    `z='min(zoom+0.0009,1.15)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`,
    `z='if(eq(on,0),1.15,max(zoom-0.0009,1.0))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`,
    `z='1.12':x='(iw-iw/zoom)*on/${frames}':y='ih/2-(ih/zoom/2)'`,
    `z='1.12':x='(iw-iw/zoom)*(1-on/${frames})':y='ih/2-(ih/zoom/2)'`,
  ];
  // Imagem que não é vertical 9:16 ganha fundo com ela mesma ampliada e
  // desfocada (sem faixa preta), igual ao ensureReelsFormat dos vídeos.
  const filters = slidePaths.map((_, i) =>
    `[${i}:v]split[a${i}][b${i}];` +
      `[a${i}]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bg${i}];` +
      `[b${i}]scale=1080:1920:force_original_aspect_ratio=decrease[fg${i}];` +
      `[bg${i}][fg${i}]overlay=(W-w)/2:(H-h)/2,` +
      `scale=1350:2400,zoompan=${moves[i % moves.length]}:d=${frames}:s=1080x1920:fps=${fps},setsar=1,format=yuv420p[s${i}]`
  );
  let last = 's0';
  for (let i = 1; i < n; i++) {
    const offset = (i * (per - T)).toFixed(3);
    const out = `x${i}`;
    filters.push(`[${last}][s${i}]xfade=transition=${XFADE_TRANSITIONS[(i - 1) % XFADE_TRANSITIONS.length]}:duration=${T}:offset=${offset}[${out}]`);
    last = out;
  }
  const muteVideoPath = path.join(dir, 'video-transicoes.mp4');
  await execFileAsync('ffmpeg', [
    ...args,
    '-filter_complex', filters.join(';'),
    '-map', `[${last}]`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-r', String(fps),
    muteVideoPath,
    '-loglevel', 'error',
  ], { maxBuffer: 10 * 1024 * 1024 });

  // O vídeo pode passar da narração (muitos slides, cada um com tempo
  // mínimo): a música cobre o vídeo inteiro e o áudio é completado com
  // silêncio, pra nunca cortar os últimos slides.
  const videoTotal = n * per - (n - 1) * T;
  let audioMixPath = narrationWavPath;
  if (musicPath) {
    audioMixPath = path.join(dir, 'audio-mix.aac');
    const fadeStart = Math.max(0, videoTotal - 2);
    await execFileAsync('ffmpeg', [
      '-y', '-i', narrationWavPath, '-i', musicPath,
      '-filter_complex',
      `[0:a]volume=1.0[a1];[1:a]atrim=0:${videoTotal.toFixed(2)},volume=0.18,afade=t=out:st=${fadeStart.toFixed(2)}:d=2[a2];[a1][a2]amix=inputs=2:duration=longest:normalize=0`,
      audioMixPath,
      '-loglevel', 'error',
    ]);
  }

  await execFileAsync('ffmpeg', [
    '-y', '-i', muteVideoPath, '-i', audioMixPath,
    '-filter_complex', '[1:a]apad[aout]', '-map', '0:v', '-map', '[aout]',
    '-c:v', 'copy', '-c:a', 'aac', '-shortest', '-movflags', '+faststart',
    outputPath,
    '-loglevel', 'error',
  ]);

  if (!workDir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

// Vídeo em movimento como ABERTURA de um vídeo maior (Franklin, 2026-10-07):
// os 8 s do Veo (caros) abrem, e a continuação é o vídeo barato — as imagens
// com movimento de câmera, uma passando pra outra. O tamanho segue o texto
// falado: narração + ~1,5 s de efeito no fim, no máximo 90 s. A voz e a
// música correm do começo ao fim sem corte; o som do Veo (ex: "whoosh") fica
// só na abertura. Regra (Franklin, 2026-10-07): uma foto ou banner DIFERENTE
// a cada ~8 s na continuação — quem chama manda uma imagem por quadro
// (motionIntroLayout diz quantas); se faltar, repete com outro movimento.
const MOTION_INTRO_MAX_SECONDS = 90;
const MOTION_INTRO_TAIL_SECONDS = 1.5;
const MOTION_INTRO_MAX_PER_SLIDE = 8; // Franklin, 2026-10-07: 10 s ficava muito tempo parado
const MOTION_INTRO_SECONDS = 8;
const MOTION_INTRO_MAX_CLIP = 15; // o cliente pode escolher 8 ou 15 s de efeito (Franklin, 2026-11-09)
const MOTION_INTRO_FADE = 0.8;
const INTRO_TRANSITIONS = ['zoomin', 'slideleft', 'fadewhite', 'circleopen', 'smoothup', 'radial', 'coverleft', 'hblur', 'wipeleft', 'revealup'];

// Tamanho do vídeo e quantos quadros (fotos/banners) a continuação tem, a
// partir da duração da fala.
function motionIntroLayout(narrationSeconds, introSeconds = MOTION_INTRO_SECONDS) {
  const tempo = Math.min(1.12, Math.max(1, (narrationSeconds + MOTION_INTRO_TAIL_SECONDS) / MOTION_INTRO_MAX_SECONDS));
  const spoken = narrationSeconds / tempo;
  const total = Math.min(MOTION_INTRO_MAX_SECONDS, Math.max(introSeconds + 2, spoken + MOTION_INTRO_TAIL_SECONDS));
  const cont = total - introSeconds + MOTION_INTRO_FADE;
  const slots = Math.max(1, Math.ceil(cont / MOTION_INTRO_MAX_PER_SLIDE));
  return { tempo, total, cont, slots };
}

async function buildMotionIntroVideo({ introPath, slidePaths, narrationWavPath, musicPath, outputPath }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-intro-'));
  try {
    const fps = 30;
    const T = MOTION_INTRO_FADE;
    const introDur = Math.min(MOTION_INTRO_MAX_CLIP, await ffprobeDuration(introPath));
    // Texto longo demais: acelera a fala até 1,12x pra caber nos 90 s; o que
    // ainda sobrar é cortado no fim. cont = continuação (sobrepõe T na emenda).
    const { tempo, total, cont, slots: k } = motionIntroLayout(await ffprobeDuration(narrationWavPath), introDur);
    const per = (cont + (k - 1) * T) / k;
    const frames = Math.ceil(per * fps);
    const sequence = Array.from({ length: k }, (_, i) => slidePaths[i % slidePaths.length]);

    // Regra (Franklin, 2026-10-07): toda imagem da parte longa tem zoom ou
    // (máx. 1,1 — mais que isso corta o título dos banners)
    // movimento de câmera bem visível, variando de uma imagem pra outra, e
    // cada troca de imagem tem uma transição diferente (INTRO_TRANSITIONS).
    const p = `(on/${frames})`;
    const moves = [
      `z='1+0.1*${p}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`, // zoom in no centro
      `z='1.1-0.1*${p}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`, // zoom out
      `z='1.06':x='(iw-iw/zoom)*${p}':y='ih/2-(ih/zoom/2)'`, // desliza pra direita
      `z='1+0.1*${p}':x='(iw-iw/zoom)*0.4':y='(ih-ih/zoom)*0.3'`, // zoom puxando pro canto de cima
      `z='1.06':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(1-${p})'`, // sobe
      `z='1.1-0.08*${p}':x='(iw-iw/zoom)*(1-${p})':y='ih/2-(ih/zoom/2)'`, // afasta deslizando
    ];
    // Item da sequência: caminho de imagem (string) ou trecho de vídeo do
    // cliente ({ video, start }) — o trecho entra sem o som dele (a narração
    // continua por cima), com o vídeo inteiro na tela e fundo desfocado.
    const args = ['-y', '-i', introPath];
    sequence.forEach((item) => {
      if (typeof item === 'object') args.push('-ss', String(item.start || 0), '-t', (per + 1).toFixed(2), '-i', item.video);
      else args.push('-framerate', String(fps), '-i', item);
    });
    const filters = [
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=${fps},setsar=1,format=yuv420p,trim=duration=${introDur.toFixed(3)},setpts=PTS-STARTPTS,settb=AVTB[s0]`,
    ];
    sequence.forEach((item, j) => {
      const i = j + 1;
      if (typeof item === 'object') {
        filters.push(
          `[${i}:v]split[a${i}][b${i}];` +
            `[a${i}]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bg${i}];` +
            `[b${i}]scale=1080:1920:force_original_aspect_ratio=decrease[fg${i}];` +
            `[bg${i}][fg${i}]overlay=(W-w)/2:(H-h)/2,fps=${fps},setsar=1,format=yuv420p,` +
            `tpad=stop_mode=clone:stop_duration=${per.toFixed(3)},trim=duration=${per.toFixed(3)},setpts=PTS-STARTPTS,settb=AVTB[s${i}]`
        );
        return;
      }
      filters.push(
        `[${i}:v]split[a${i}][b${i}];` +
          `[a${i}]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bg${i}];` +
          `[b${i}]scale=1080:1920:force_original_aspect_ratio=decrease[fg${i}];` +
          `[bg${i}][fg${i}]overlay=(W-w)/2:(H-h)/2,` +
          `scale=1350:2400,zoompan=${moves[j % moves.length]}:d=${frames}:s=1080x1920:fps=${fps},setsar=1,format=yuv420p,settb=AVTB[s${i}]`
      );
    });
    let last = 's0';
    let length = introDur;
    for (let i = 1; i <= k; i++) {
      const out = `x${i}`;
      // Emenda da abertura: dissolve suave; entre as imagens, transições variadas.
      const transition = i === 1 ? 'fade' : INTRO_TRANSITIONS[(i - 2) % INTRO_TRANSITIONS.length];
      filters.push(`[${last}][s${i}]xfade=transition=${transition}:duration=${T}:offset=${(length - T).toFixed(3)}[${out}]`);
      length += per - T;
      last = out;
    }
    const muteVideoPath = path.join(dir, 'video-mudo.mp4');
    await execFileAsync('ffmpeg', [
      ...args,
      '-filter_complex', filters.join(';'),
      '-map', `[${last}]`, '-t', total.toFixed(3),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-r', String(fps),
      muteVideoPath,
      '-loglevel', 'error',
    ], { maxBuffer: 10 * 1024 * 1024 });

    // Áudio: voz do começo ao fim + música baixa em loop + som do Veo só na
    // abertura (some aos poucos no último segundo dela).
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', introPath,
    ]);
    const hasIntroAudio = !!stdout.trim();
    const audioArgs = ['-y', '-i', narrationWavPath];
    const parts = [`[0:a]atempo=${tempo.toFixed(3)},volume=1.0[voice]`];
    const mixIn = ['[voice]'];
    let idx = 1;
    if (musicPath) {
      audioArgs.push('-stream_loop', '-1', '-i', musicPath);
      parts.push(`[${idx}:a]atrim=0:${total.toFixed(2)},volume=0.18,afade=t=out:st=${Math.max(0, total - 2).toFixed(2)}:d=2[music]`);
      mixIn.push('[music]');
      idx += 1;
    }
    if (hasIntroAudio) {
      audioArgs.push('-i', introPath);
      parts.push(`[${idx}:a]atrim=0:${introDur.toFixed(2)},volume=0.45,afade=t=out:st=${Math.max(0, introDur - 1).toFixed(2)}:d=1[sfx]`);
      mixIn.push('[sfx]');
    }
    parts.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:duration=longest:normalize=0,apad[aout]`);
    const audioPath = path.join(dir, 'audio.m4a');
    await execFileAsync('ffmpeg', [
      ...audioArgs,
      '-filter_complex', parts.join(';'),
      '-map', '[aout]', '-t', total.toFixed(3), '-c:a', 'aac', '-b:a', '160k',
      audioPath,
      '-loglevel', 'error',
    ]);

    await execFileAsync('ffmpeg', [
      '-y', '-i', muteVideoPath, '-i', audioPath,
      '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'copy', '-t', total.toFixed(3), '-movflags', '+faststart',
      outputPath,
      '-loglevel', 'error',
    ]);
    return { duration: total };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Estabiliza um vídeo tremido (câmera na mão) — filtro `deshake` nativo do
// FFmpeg (não precisa de libvidstab nem nenhuma lib extra, funciona em
// qualquer build padrão). Só aplicado quando o cliente pede explicitamente
// (ver lib/gemini.js, plan.stabilizeVideo) — não é ativado sozinho, e não é
// perfeito pra tremido muito forte, mas reduz bastante tremido leve/médio de
// filmagem com celular na mão.
// Desde 2026-10-27 usa o vidstab (2 passadas: mede o tremido quadro a quadro
// e depois corrige só isso, com zoom mínimo pra não aparecer borda) — bem
// melhor que o deshake. Se o vidstab falhar, cai no deshake de antes.
async function stabilizeVideo(inputPath, outputPath) {
  // O .trf fica na pasta de trabalho e o ffmpeg roda nela (cwd), pra o
  // caminho no filtro ser só o nome — caminho com ":" quebra o filtro.
  const workDir = path.dirname(path.resolve(outputPath));
  const trfName = `vidstab-${Date.now()}.trf`;
  const trf = path.join(workDir, trfName);
  try {
    await execFileAsync('ffmpeg', [
      '-y', '-i', path.resolve(inputPath),
      '-vf', `vidstabdetect=shakiness=6:accuracy=15:result=${trfName}`,
      '-f', 'null', '-',
      '-loglevel', 'error',
    ], { cwd: workDir });
    await execFileAsync('ffmpeg', [
      '-y', '-i', path.resolve(inputPath),
      '-vf', `vidstabtransform=input=${trfName}:smoothing=20:optzoom=1:interpol=bicubic,unsharp=5:5:0.6:3:3:0.3`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'copy', '-movflags', '+faststart',
      path.resolve(outputPath),
      '-loglevel', 'error',
    ], { cwd: workDir });
  } catch (error) {
    console.error('[media-pipeline] vidstab falhou, usando deshake:', error.message);
    await execFileAsync('ffmpeg', [
      '-y', '-i', inputPath,
      '-vf', 'deshake',
      '-c:a', 'copy',
      outputPath,
      '-loglevel', 'error',
    ]);
  } finally {
    await fs.rm(trf, { force: true }).catch(() => {});
  }
}

// Mixa uma música de fundo em volume baixo sob o áudio ORIGINAL de um vídeo
// já existente (diferente de buildNarratedSlideshow, que monta um vídeo do
// zero) — usado quando o cliente quer o vídeo real dele publicado, só com
// música de fundo, sem trocar a fala/áudio original. A música repete em
// loop se for mais curta que o vídeo.
async function mixMusicUnderVideo(videoPath, musicPath, outputPath) {
  // Vídeo sem nenhuma faixa de áudio (gravação muda): a música vira o áudio
  // do vídeo, num volume normal, em vez do ffmpeg falhar procurando [0:a].
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', videoPath,
  ]);
  if (!stdout.trim()) {
    await execFileAsync('ffmpeg', [
      '-y', '-i', videoPath, '-stream_loop', '-1', '-i', musicPath,
      '-map', '0:v', '-map', '1:a', '-filter:a', 'volume=0.6',
      '-c:v', 'copy', '-c:a', 'aac', '-shortest',
      outputPath,
      '-loglevel', 'error',
    ]);
    return;
  }
  await execFileAsync('ffmpeg', [
    '-y', '-i', videoPath, '-stream_loop', '-1', '-i', musicPath,
    // normalize=0: sem isso o amix corta cada entrada pela metade e a música
    // (já baixa) sumia — achado real 2026-10-27, pedido da Jaqueline.
    '-filter_complex', '[1:a]volume=0.22[music];[0:a][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]',
    '-map', '0:v', '-map', '[aout]',
    '-c:v', 'copy', '-c:a', 'aac', '-shortest',
    outputPath,
    '-loglevel', 'error',
  ]);
}

// Grava uma narração (voz escolhida pelo cliente) POR CIMA de um vídeo real
// dele — pedido do Franklin 2026-09-24: vídeo só com música e texto na tela,
// cliente escolhia a voz e ela era ignorada. O áudio original (música) fica
// por baixo, mais baixo. Se a narração passar um pouco da duração do vídeo,
// acelera a fala até 1,3x; o que ainda sobrar é cortado no fim do vídeo.
async function narrateOverVideo(videoPath, narrationWavPath, outputPath) {
  const videoDuration = await ffprobeDuration(videoPath);
  const narrationDuration = await ffprobeDuration(narrationWavPath);
  const tempo = Math.min(1.3, Math.max(1, narrationDuration / Math.max(videoDuration - 0.3, 1)));
  const voice = `[1:a]atempo=${tempo.toFixed(3)},volume=1.0[voice]`;
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', videoPath,
  ]);
  const filter = stdout.trim()
    ? `${voice};[0:a]volume=0.25[bed];[bed][voice]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`
    : `${voice};[voice]apad[aout]`;
  await execFileAsync('ffmpeg', [
    '-y', '-i', videoPath, '-i', narrationWavPath,
    '-filter_complex', filter,
    '-map', '0:v', '-map', '[aout]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-t', String(videoDuration),
    outputPath,
    '-loglevel', 'error',
  ]);
}

// Garante que o vídeo está no formato que o Facebook/Instagram exigem pra
// Reels (vertical 9:16, mínimo 540x960) — achado real 2026-09-23: o vídeo da
// Jaqueline (RJ Inox) tinha 368x448; a API do Facebook aceitou, respondeu
// "published", mas o Reel nunca apareceu pra ninguém na página. Se o vídeo
// já está no padrão, devolve o mesmo buffer sem mexer. Senão, converte pra
// 1080x1920: o vídeo inteiro no centro (sem cortar nada) e o fundo com o
// próprio vídeo ampliado e desfocado, em vez de faixas pretas. Áudio original
// preservado. Se o ffmpeg falhar, devolve o original (não trava o pedido).
async function ensureReelsFormat(buffer, name = 'video.mp4') {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-reels-'));
  try {
    const inPath = path.join(workDir, `in-${path.basename(name)}`);
    const outPath = path.join(workDir, 'reels.mp4');
    await fs.writeFile(inPath, buffer);

    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height:stream_side_data=rotation:stream_tags=rotate',
      '-of', 'json', inPath,
    ]);
    const stream = (JSON.parse(stdout).streams || [])[0] || {};
    let width = Number(stream.width) || 0;
    let height = Number(stream.height) || 0;
    const rotation = Math.abs(Number(
      (stream.side_data_list || []).map((s) => s.rotation).find((r) => r !== undefined) ??
      (stream.tags && stream.tags.rotate) ?? 0
    ));
    if (rotation === 90 || rotation === 270) [width, height] = [height, width];

    const isVertical916 = width > 0 && Math.abs(width / height - 9 / 16) < 0.02;
    // webm (câmera do app) sempre converte: Facebook/Instagram não aceitam webm.
    const isWebm = /\.webm$/i.test(name);
    if (isVertical916 && height >= 960 && !isWebm) return { buffer, converted: false, width, height };

    await execFileAsync('ffmpeg', [
      '-y', '-i', inPath,
      '-filter_complex',
      '[0:v]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=10:2,scale=1080:1920[bg];' +
        '[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg];' +
        '[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p[v]',
      '-map', '[v]', '-map', '0:a?',
      // Teto de taxa: vídeo de 480x854 e 61 s da Alessandra (2026-10-29) foi
      // de 7,8 MB pra 44 MB só com o crf, e o GitHub recusou ("file is too
      // large") — o pedido travou sem ir pra aprovação. Com 2,5 Mbps ficou
      // 20 MB (90 s ≈ 30 MB).
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '2500k', '-bufsize', '5000k',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
      '-movflags', '+faststart',
      outPath,
      '-loglevel', 'error',
    ], { maxBuffer: 10 * 1024 * 1024 });
    return { buffer: await fs.readFile(outPath), converted: true, width, height };
  } catch (error) {
    console.error(`[media-pipeline] ensureReelsFormat falhou pra ${name}, usando original:`, error.message);
    return { buffer, converted: false };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Vídeo grande do celular (Jaqueline, 2026-10-20: 3 pedidos "sem mídia" no
// mesmo dia): o GitHub não guardava o arquivo e o pedido seguia vazio. Acima
// de UPLOAD_SHRINK_BYTES, reencoda em até 1080p (lado menor), H.264 + AAC,
// mantendo duração, som e orientação. Se o ffmpeg falhar, devolve o original.
const UPLOAD_SHRINK_BYTES = 25 * 1024 * 1024;
async function shrinkVideoForUpload(buffer, name = 'video.mp4') {
  if (!buffer || buffer.length <= UPLOAD_SHRINK_BYTES) return { buffer, name, shrunk: false };
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-shrink-'));
  try {
    const inPath = path.join(workDir, `in-${path.basename(name)}`);
    const outPath = path.join(workDir, 'out.mp4');
    await fs.writeFile(inPath, buffer);
    // Teto de taxa pela duração, pra caber em ~22 MB (Franklin, 2026-12-16:
    // vídeo de 59 s foi de 70,6 pra 43,5 MB com o teto fixo de 6 Mbps e o
    // GitHub recusou "file is too large" — o pedido não saiu).
    const dur = await ffprobeDuration(inPath).catch(() => 0);
    const kbps = dur > 0 ? Math.max(500, Math.min(6000, Math.floor((22 * 8 * 1024) / dur) - 128)) : 2500;
    await execFileAsync('ffmpeg', [
      '-y', '-i', inPath,
      '-vf', "scale='if(gt(iw,ih),-2,min(1080,iw))':'if(gt(iw,ih),min(1080,ih),-2)',fps=30,format=yuv420p",
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`,
      '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
      '-movflags', '+faststart',
      outPath,
      '-loglevel', 'error',
    ], { maxBuffer: 10 * 1024 * 1024, timeout: 150000 });
    const out = await fs.readFile(outPath);
    if (out.length >= buffer.length) return { buffer, name, shrunk: false };
    return { buffer: out, name: name.replace(/\.[^.]+$/, '') + '.mp4', shrunk: true };
  } catch (error) {
    console.error(`[media-pipeline] shrinkVideoForUpload falhou pra ${name} (${(buffer.length / 1048576).toFixed(1)} MB):`, error.message);
    return { buffer, name, shrunk: false };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Post de foto no TikTok só aceita JPG/WEBP (PNG é recusado) — converte
// qualquer imagem pra JPG. Se o ffmpeg falhar, devolve o original.
async function toJpeg(buffer, name = 'imagem.png') {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-jpg-'));
  try {
    const inPath = path.join(workDir, `in-${path.basename(name)}`);
    const outPath = path.join(workDir, 'foto.jpg');
    await fs.writeFile(inPath, buffer);
    await execFileAsync('ffmpeg', ['-y', '-i', inPath, '-q:v', '2', outPath, '-loglevel', 'error']);
    return { buffer: await fs.readFile(outPath), converted: true };
  } catch (error) {
    console.error(`[media-pipeline] toJpeg falhou pra ${name}, usando original:`, error.message);
    return { buffer, converted: false };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Um quadro do vídeo (JPG) pra servir de referência de banner — usado quando
// o vídeo do cliente mostra preço e não veio nenhuma foto junto.
async function extractVideoFrame(buffer, name = 'video.mp4', fraction = 0.5) {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-frame-'));
  try {
    const inPath = path.join(workDir, `in-${path.basename(name)}`);
    const outPath = path.join(workDir, 'quadro.jpg');
    await fs.writeFile(inPath, buffer);
    const duration = await ffprobeDuration(inPath).catch(() => 0);
    const at = duration > 2 ? duration * fraction : 0;
    await execFileAsync('ffmpeg', ['-y', '-ss', String(at), '-i', inPath, '-frames:v', '1', '-q:v', '2', outPath, '-loglevel', 'error']);
    return await fs.readFile(outPath);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Quadros candidatos pra imagem base do vídeo em movimento, do mais nítido pro
// mais borrado. Achado real 2026-10-13 (Alessandra): o quadro fixo do meio do
// vídeo caiu num close tremido da câmera passando e a abertura inteira virou
// um borrão. Agora pega 9 quadros (10% a 90%), mede o borrão de cada um com o
// filtro blurdetect do ffmpeg e devolve os mais nítidos.
async function extractSharpVideoFrames(buffer, name = 'video.mp4', keep = 4) {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvo-frames-'));
  try {
    const inPath = path.join(workDir, `in-${path.basename(name)}`);
    await fs.writeFile(inPath, buffer);
    const duration = await ffprobeDuration(inPath).catch(() => 0);
    const fractions = duration > 2 ? [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] : [0];
    const frames = [];
    for (let i = 0; i < fractions.length; i++) {
      const outPath = path.join(workDir, `quadro-${i}.jpg`);
      try {
        await execFileAsync('ffmpeg', ['-y', '-ss', String(duration * fractions[i]), '-i', inPath, '-frames:v', '1', '-q:v', '2', outPath, '-loglevel', 'error']);
        let blur = 999;
        try {
          const { stderr } = await execFileAsync('ffmpeg', ['-i', outPath, '-vf', 'blurdetect', '-f', 'null', '-']);
          const m = /blur mean:\s*([\d.]+)/i.exec(stderr);
          if (m) blur = Number(m[1]);
        } catch (_) { /* sem medida: fica por último */ }
        frames.push({ buffer: await fs.readFile(outPath), blur, at: duration * fractions[i] });
      } catch (_) { /* quadro ilegível: pula */ }
    }
    frames.sort((a, b) => a.blur - b.blur);
    return frames.slice(0, keep);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Stories do Instagram só aceita vídeo de até 60 s — o Meta devolve só um
// "Fatal" seco se passar (achado real 2026-11-17, vídeo de 65 s da Ale).
// Divide em partes iguais de no máximo `maxSeconds`, na ordem, prontas pra
// sair em Stories seguidos (igual o próprio app do Instagram faz).
async function splitVideoForStories(buffer, name = 'video.mp4', maxSeconds = 59) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stories-'));
  try {
    const src = path.join(dir, 'in' + (path.extname(name) || '.mp4'));
    await fs.writeFile(src, buffer);
    const duration = await ffprobeDuration(src);
    if (!(duration > maxSeconds)) return { duration, parts: [buffer] };
    const count = Math.ceil(duration / maxSeconds);
    const len = duration / count;
    const parts = [];
    for (let i = 0; i < count; i++) {
      const out = path.join(dir, `parte${i + 1}.mp4`);
      await execFileAsync('ffmpeg', ['-y', '-ss', String(i * len), '-i', src, '-t', String(len), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-loglevel', 'error', out], { maxBuffer: 10 * 1024 * 1024 });
      parts.push(await fs.readFile(out));
    }
    return { duration, parts };
  } finally {
    fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Anúncio recusado pela música (Franklin, 04/12/2026): tira todo o áudio do
// vídeo (musicPath null) ou troca o áudio inteiro por uma música liberada,
// em loop até o fim do vídeo, com fade no final. A imagem não é re-encodada.
async function replaceVideoAudio(buffer, musicPath = null) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'troca-audio-'));
  const inPath = path.join(dir, 'in.mp4');
  const outPath = path.join(dir, 'out.mp4');
  try {
    await fs.writeFile(inPath, buffer);
    if (!musicPath) {
      await execFileAsync('ffmpeg', ['-y', '-i', inPath, '-map', '0:v:0', '-c:v', 'copy', '-an', '-movflags', '+faststart', outPath, '-loglevel', 'error']);
    } else {
      const dur = await ffprobeDuration(inPath).catch(() => 0);
      const fade = dur > 3 ? `,afade=t=out:st=${(dur - 1.5).toFixed(2)}:d=1.5` : '';
      await execFileAsync('ffmpeg', [
        '-y', '-i', inPath, '-stream_loop', '-1', '-i', musicPath,
        '-map', '0:v:0', '-map', '1:a:0', '-filter:a', `volume=0.7${fade}`,
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart',
        outPath, '-loglevel', 'error',
      ]);
    }
    return await fs.readFile(outPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { replaceVideoAudio, splitVideoForStories, shrinkVideoForUpload, extractSharpVideoFrames, buildMotionIntroVideo, motionIntroLayout, MOTION_INTRO_MAX_SECONDS, extractVideoFrame, prepareClientNarration, standardizeToCanvas, buildNarratedSlideshow, buildTransitionSlideshow, ffprobeDuration, stabilizeVideo, mixMusicUnderVideo, narrateOverVideo, ensureReelsFormat, toJpeg };
