<?php
// Treinamento Máquina de Vendas Online = entrada no aplicativo. Produto com opções (um plano por opção) + página de vendas.
require_once ABSPATH . 'wp-admin/includes/image.php';
require_once ABSPATH . 'wp-admin/includes/file.php';
require_once ABSPATH . 'wp-admin/includes/media.php';
wp_set_current_user(1);
kses_remove_filters();

$dir = ABSPATH . 'import/';
$media = function ($file, $alt) use ($dir) {
	$found = get_posts(array('post_type' => 'attachment', 'meta_key' => '_mvo_origem', 'meta_value' => $file, 'numberposts' => 1, 'fields' => 'ids'));
	if ($found) return $found[0];
	$tmp = wp_tempnam($file);
	copy($dir . $file, $tmp);
	$id = media_handle_sideload(array('name' => $file, 'tmp_name' => $tmp), 0, $alt);
	if (is_wp_error($id)) { echo "ERRO $file\n"; return 0; }
	update_post_meta($id, '_wp_attachment_image_alt', $alt);
	update_post_meta($id, '_mvo_origem', $file);
	return $id;
};
$url = function ($file, $size = 'large') { $f = get_posts(array('post_type' => 'attachment', 'meta_key' => '_mvo_origem', 'meta_value' => $file, 'numberposts' => 1, 'fields' => 'ids')); return $f ? wp_get_attachment_image_url($f[0], $size) : ''; };

// Planos: fonte = cartões do app (app/hostnet-server/public/index.html). Preços provisórios até o Franklin definir.
$planos = array(
	array('nome' => 'Plano Iniciante', 'preco' => '100', 'img' => 'hero-robo-crop.png', 'frase' => 'Para começar a vender pela internet com o básico bem feito.', 'itens' => array(
		'Social media: tráfego orgânico e criação de imagens, banners e vídeos.',
		'Gestor de tráfego: anúncios no Meta Ads (Facebook e Instagram).',
		'2 redes sociais (Facebook e Instagram), até 10 posts por dia.',
		'30 imagens e 7 vídeos por IA por mês (3 em movimento).',
		'Relatórios automáticos das suas redes sociais.',
		'Limite para investir em anúncios: até R$ 200.',
	)),
	array('nome' => 'Plano Profissional', 'preco' => '200', 'img' => 'plan-profissional-robo.jpg', 'frase' => 'O aplicativo com a cara da sua empresa e mais alcance.', 'itens' => array(
		'Aplicativo com a logo, as cores e o nome da sua empresa.',
		'Gestor de tráfego: anúncios no Meta Ads e TikTok Ads.',
		'3 redes sociais e posts ilimitados.',
		'90 imagens e 10 vídeos por IA por mês (4 em movimento).',
		'Até 10 agendamentos de posts por mês, nos melhores horários.',
		'Limite para investir em anúncios: até R$ 400.',
	)),
	array('nome' => 'Plano Especialista', 'preco' => '300', 'img' => 'plan-especialista-robo.jpg', 'frase' => 'Para quem quer crescer com anúncios em todas as plataformas.', 'itens' => array(
		'Aplicativo com a logo, as cores e o nome da sua empresa.',
		'Gestor de tráfego: anúncios no Meta Ads, TikTok Ads e Google Ads.',
		'5 redes sociais, posts e agendamentos ilimitados.',
		'150 imagens e 30 vídeos por IA por mês (8 em movimento).',
		'Todas as integrações.',
		'Limite para investir em anúncios: até R$ 600.',
	)),
	array('nome' => 'Plano Personalizado', 'preco' => '400', 'img' => 'plan-personalizado-loja.jpg', 'frase' => 'Tudo que a sua empresa precisa: redes, anúncios, site e loja online.', 'itens' => array(
		'Aplicativo com a cara da sua empresa no seu domínio próprio.',
		'Criação de site e loja online para vender produtos e serviços.',
		'Dropshipping: venda produtos com estoque de terceiros, sem estoque próprio.',
		'Hospedagem incluída enquanto você for cliente (o domínio é seu).',
		'Todas as redes sociais, inclusive várias contas da mesma rede.',
		'Análise de mercado e de concorrentes, calendário editorial e usuários ilimitados.',
		'Limite para investir em anúncios: até R$ 800.',
	)),
	array('nome' => 'Treinamento Criação de Aplicativos', 'preco' => '500', 'img' => 'treinamento-tudo-em-um-app.jpg', 'frase' => 'Crie o seu produto digital: um aplicativo para a sua empresa, para ensinar ou para vender.', 'itens' => array(
		'Seu próprio aplicativo (o seu produto digital) criado junto com a gente.',
		'Aprenda a criar apps, sites e lojas com o Claude Code (Anthropic).',
		'Ganhe na construção do projeto e na assinatura mensal de cada cliente.',
		'Hospedagem e suporte para o seu app e até 5 apps ou sites dos seus clientes.',
		'Suporte humanizado ao vivo, todos os dias.',
		'Limite para investir em anúncios: até R$ 1.000.',
	)),
);
foreach ($planos as $p) $media($p['img'], $p['nome'] . ' - Máquina de Vendas Online');

// MVO_SO_PAGINA=1: só reescreve o texto (página + descrição do produto), sem
// mexer em nome, fotos, preços e opções do produto (30/11/2026: texto EUGÊNCIA).
$so_pagina = getenv('MVO_SO_PAGINA') === '1';
if ($so_pagina) {
	$pid = wc_get_product_id_by_sku('MVO-TREINAMENTO');
	$var_ids = array();
	foreach (wc_get_product($pid)->get_children() as $vid) $var_ids[wc_get_product($vid)->get_attribute('plano')] = $vid;
} else {
// 1) Produto com opções (troca o produto simples antigo, mesmo endereço)
$cat = get_term_by('slug', 'marketing-digital', 'product_cat');
$old = wc_get_product_id_by_sku('MVO-TREINAMENTO');
if ($old && wc_get_product($old)->get_type() !== 'variable') { wc_get_product($old)->delete(true); $old = 0; }
$product = $old ? wc_get_product($old) : new WC_Product_Variable();
$product->set_name('Treinamento Máquina de Vendas Online');
$product->set_slug('treinamento-maquina-de-vendas-online');
$product->set_sku('MVO-TREINAMENTO');
$product->set_status('publish');
$product->set_featured(true);
$product->set_category_ids(array($cat->term_id));
$product->set_image_id($media('MAQUINA-DE-VENDAS-1.jpeg', 'Treinamento Máquina de Vendas Online'));
$product->set_gallery_image_ids(array_map(function ($p) use ($media) { return $media($p['img'], $p['nome']); }, $planos));
$attr = new WC_Product_Attribute();
$attr->set_name('Plano');
$attr->set_options(array_column($planos, 'nome'));
$attr->set_visible(true);
$attr->set_variation(true);
$product->set_attributes(array($attr));
$product->set_short_description('<p>Aprenda a usar o <strong>aplicativo Máquina de Vendas Online</strong> e coloque a sua empresa para vender pela internet: redes sociais, anúncios, relatórios, site e loja online, tudo num só lugar.</p><p>Escolha o seu plano abaixo. Comece no Iniciante e suba de plano quando a sua empresa crescer. <strong>Valores por mês.</strong></p>');
$pid = $product->save();

$var_ids = array();
$existing = array();
foreach ($product->get_children() as $vid) { $v = wc_get_product($vid); $existing[$v->get_attribute('plano')] = $vid; }
foreach ($planos as $i => $p) {
	$v = isset($existing[$p['nome']]) ? wc_get_product($existing[$p['nome']]) : new WC_Product_Variation();
	$v->set_parent_id($pid);
	$v->set_attributes(array('plano' => $p['nome']));
	$v->set_regular_price($p['preco']);
	$v->set_virtual(true);
	$v->set_status('publish');
	$v->set_menu_order($i);
	$v->set_description(implode(' · ', $p['itens']));
	$var_ids[$p['nome']] = $v->save();
}
$product->set_default_attributes(array('plano' => 'Plano Iniciante'));
$product->save();
WC_Product_Variable::sync($pid);
}

$checkout = wc_get_checkout_url();
$buy = function ($p) use ($pid, $var_ids, $checkout) { return add_query_arg(array('add-to-cart' => $pid, 'variation_id' => $var_ids[$p['nome']], 'attribute_plano' => $p['nome']), $checkout); };
$wa = 'https://wa.me/5521999059608?text=' . rawurlencode('Olá! Quero saber mais sobre o aplicativo Máquina de Vendas Online.');

// 2) Conteúdo no visual das páginas de plano do app (classes em mu-plugins/mvo-design.css)
foreach (array('treinamento-tudo-em-um-app.jpg' => 'Robô de IA: tudo em um só app, marketing, administração, loja e atendimento', 'time-agentes-ia.jpg' => 'Time de robôs de IA, cada um no seu computador', 'support-robot-cutout.png' => 'Robô do chat de suporte', 'app-icon-1024.png' => 'Máquina de Vendas Online') as $f => $a) $media($f, $a);

// Ícone e logo do site = ícone do app
$icon = get_posts(array('post_type' => 'attachment', 'meta_key' => '_mvo_origem', 'meta_value' => 'app-icon-1024.png', 'numberposts' => 1, 'fields' => 'ids'));
if ($icon) { update_option('site_icon', $icon[0]); set_theme_mod('custom_logo', $icon[0]); }

// Time de agentes de IA: mesma fonte das páginas de plano (só os ativos)
$times = array();
$r = wp_remote_get('https://app.franklinmorais.com/api/agentes-catalogo', array('timeout' => 20));
if (!is_wp_error($r)) { $j = json_decode(wp_remote_retrieve_body($r), true); if (!empty($j['catalogo'])) $times = $j['catalogo']; }

$cores = array('b-accent', 'b-gold', 'b-blue', 'b-violet', 'b-green', 'b-pink', 'b-blue', 'b-accent');
$estrategias = array(
	array('🎨', 'Social media (tráfego orgânico)', 'Nossos robôs criam imagens, banners e vídeos com inteligência artificial, inclusive vídeos com movimento, narração e música. Escrevem um texto diferente para cada rede e publicam no Facebook, Instagram, YouTube e outras, depois que você aprova com um toque.'),
	array('🎯', 'Gestor de tráfego (tráfego pago)', 'Todos os planos têm gestor de tráfego: criamos e gerenciamos suas campanhas no Meta Ads, TikTok Ads e Google Ads (conforme o plano), para levar o seu produto até o cliente certo, na hora certa.'),
	array('📊', 'Relatórios automáticos', 'Acompanhe seguidores, curtidas, comentários, engajamento e o resultado dos anúncios num painel simples, sem planilha e sem complicação.'),
	array('🛒', 'Site e loja online', 'No Plano Personalizado, a sua empresa ganha site e loja online no seu domínio, com hospedagem incluída, para vender os seus produtos e serviços 24 horas por dia.'),
	array('📦', 'Dropshipping', 'Venda com estoque de terceiros: a sua loja online já vem pronta para oferecer produtos sem você precisar comprar estoque nem cuidar do envio. Você escolhe o que quer vender e foca em vender.'),
	array('🎓', 'Produto digital: o seu próprio aplicativo', 'No Treinamento Criação de Aplicativos, você aprende a montar o seu produto digital, que é um aplicativo, qualquer que seja a sua profissão. Use o app para trabalhar a sua empresa, ensinar outras pessoas ou vender produtos e serviços, e ganhe dinheiro vendendo aplicativos para outras empresas.'),
	array('📱', 'O aplicativo com a cara da sua empresa', 'A partir do Profissional, o app fica com a logo, as cores e o nome da sua marca: sua equipe usa como se fosse o aplicativo próprio da empresa.'),
	array('🤖', 'Inteligência artificial ao seu lado', 'Peça o que precisa direto no app: um banner, um vídeo, uma ideia de postagem ou uma dúvida sobre o seu plano. Nossos robôs respondem e criam na hora.'),
);
$empresas = array('MATERIAL-DE-CONSTRUCAO-31.png' => 'Kleber Materiais de Construção', 'Borcelle-Heavy-Rental-7.png' => 'RJ Inox', '9.png' => 'PHL Cell', 'PHLCELL-80.png' => 'NR Cell', 'PETISCARIA2-3.png' => 'RN Petiscaria', 'POST-INSTAGRAN-4.png' => 'Materiais de Construção João Pinheiro', 'HAMBURGUERIA2.png' => 'Cachorrão da Violante', 'WhatsApp-Image-2025-01-29-at-14.04.57.jpeg' => 'Saponificantes');
$alunos = array('19.png' => 'Ludy Depósito de Bebidas', '19-1.png' => 'PHL Cell', 'ALUNO6.jpeg' => 'R$ 15 de retorno para cada R$ 1 investido em anúncios', 'ALUNO-1.jpeg' => 'Loja vendendo na internet', 'ALUNO-3.jpeg' => 'Faturamento mensal triplicado', 'ALUNO-4.jpeg' => 'Anúncios na internet', 'ALUNO-2.jpeg' => 'Vendendo no Google, Facebook, Instagram, TikTok, Kwai e YouTube', 'ALUNO-5.jpeg' => 'Treinamento de Panfletagem Digital', 'WhatsApp-Image-2024-08-23-at-10.02.26.jpeg' => 'Turma de gestor de tráfego', 'WhatsApp-Image-2024-08-23-at-10.04.39.jpeg' => 'Aula de anúncios online');
$plan_cores = array('b-green', 'b-blue', 'b-gold', 'b-violet', 'b-pink');
ob_start(); ?>
<style>html{scroll-behavior:smooth}.mvo section,.mvo #planos{scroll-margin-top:90px}.mvo a.pill{text-decoration:none!important;cursor:pointer}.mvo a.pill:hover{filter:brightness(1.25)}.mvo-indice{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:16px;font-size:.9rem}.mvo-indice a{padding:6px 12px;border:1px solid rgba(127,127,127,.45);border-radius:999px;color:inherit;font-weight:600;text-decoration:none!important}.mvo-indice a:hover{border-color:#ff5a36}</style>
<div class="mvo">
<div class="wrap">
<header class="hero">
<div>
<h1 class="hero-title">Treinamento</h1>
<p class="hero-sub">Máquina de <em>Vendas Online</em></p>
<p class="txt" style="margin-bottom:6px;">Uma criação da <b>EUGÊNCIA</b>, a agência de marketing do Maestro <b>Franklin Morais</b>: uma pessoa só regendo um time de <b>48 agentes de inteligência artificial</b>.</p>
<p class="txt"><b>Transformamos empresários offline em empresários online.</b> Aprenda a usar o nosso aplicativo e coloque a sua empresa para vender pela internet com <b>tráfego orgânico</b> (redes sociais todos os dias) e <b>tráfego pago</b> (anúncios feitos e acompanhados pelo nosso gestor de tráfego). Relatórios, site, loja online, dropshipping e o seu próprio aplicativo: tudo num só lugar, com nossos robôs de inteligência artificial trabalhando para você.</p>
<div class="price-row"><a class="pill green" href="#trafego">📈 Gestor de tráfego em todos os planos</a><a class="pill green" href="#trafego">🌱 Tráfego orgânico + 🎯 tráfego pago</a><a class="pill blue" href="#cut-estudio">✂️ Novo: Cut Estúdio, o editor de foto e vídeo</a><a class="pill blue" href="#planos">Suba de plano quando quiser</a></div>
<div class="btns"><a class="btn orange" href="#planos">👇 Escolher meu plano</a><a class="btn" href="<?php echo esc_url($wa); ?>" target="_blank" rel="noopener">💬 Falar no WhatsApp</a></div>
<nav class="mvo-indice" aria-label="Nesta página"><b>📑 Nesta página:</b> <a href="#eugencia">EUGÊNCIA e o Maestro</a><a href="#missao">Nossa missão e os 4 pilares</a><a href="#trafego">Tráfego pago e orgânico</a><a href="#aplicativo">O aplicativo</a><a href="#recursos">Tudo o que você faz no app</a><a href="#cut-estudio">Cut Estúdio</a><a href="#niveis">Os níveis dos planos</a><a href="#como-funciona">Como funciona</a><a href="#estrategias">Estratégias</a><a href="#planos">Planos e preços</a><a href="#time">Time de agentes</a><a href="#suporte">Suporte</a><a href="#clientes">Clientes</a><a href="#alunos">Casos reais</a></nav>
</div>
<img class="hero-img" src="<?php echo esc_url($url('treinamento-tudo-em-um-app.jpg')); ?>" alt="Robô de IA: tudo em um só app" />
</header>
</div>

<section id="eugencia"><div class="wrap">
<span class="kicker">Quem está por trás</span>
<h2>🎼 EUGÊNCIA: a agência de uma pessoa só</h2>
<p class="lead">Não é uma agência com dezenas de funcionários e custos altos. É <b style="color:var(--mvo-text);">um Maestro e uma orquestra de robôs</b>: o Franklin define a estratégia e cuida de cada cliente, e os agentes de inteligência artificial executam o trabalho, todos os dias. Por isso a Máquina de Vendas Online consegue entregar serviço de agência completa por um preço que cabe no bolso do pequeno empresário.</p>
<div class="grid g3">
<div class="card b-gold"><div class="ico">🎼</div><h3>O Maestro: Franklin Morais</h3><p>Fundador da EUGÊNCIA e Maestro da Máquina de Vendas Online. Ele rege tudo: define a estratégia de cada empresa, aprova as campanhas e treina você e a sua equipe a usar o aplicativo.</p></div>
<div class="card b-blue"><div class="ico">🧠</div><h3>O gerente: um agente de IA</h3><p>Abaixo do Maestro trabalha o agente gerente, o Claude (inteligência artificial da Anthropic). Ele organiza as tarefas, cuida do aplicativo e chama o especialista certo para cada trabalho.</p></div>
<div class="card b-green"><div class="ico">🤖</div><h3>O time: 48 agentes + 24 na reserva</h3><p>Os funcionários da agência são agentes de IA, cada um especialista em uma área: redes sociais, tráfego pago, conteúdo, design, vendas, financeiro e desenvolvimento de apps. Quando a demanda cresce, os 24 da reserva entram em campo.</p></div>
</div>
<div class="card b-gold" style="margin-top:18px;"><div class="ico">📜</div><h3>A trajetória do Maestro: mais de 30 anos empreendendo</h3>
<p>O Franklin começou com 16 anos, vendendo a mobilete que ganhou do pai para comprar mercadoria no Paraguai e revender. Desde então, nunca parou de empreender, de estudar e de aplicar o marketing de vendas nos próprios negócios. Tudo o que você aprende aqui ele testou primeiro na prática, sozinho, como autodidata.</p>
<ul class="check">
<li><b>1994 a 1996:</b> primeiro negócio, aos 16 anos: viagens ao Paraguai para comprar tênis, relógios, roupas e bonés para revender.</li>
<li><b>1997 e 1998:</b> entregador de pizza que virou gerente de marketing da pizzaria. Montou equipes de panfletagem e os pedidos explodiram: ali nasceu a ideia de uma máquina de vendas.</li>
<li><b>1999 e 2000:</b> telemarketing, curso "Como iniciar o seu próprio negócio", informática, edição de imagens e vídeos. Conheceu o computador e a internet e concluiu o 2º grau.</li>
<li><b>2001:</b> abriu com a família a Time Pizza (Três Irmãos Pizzaria), usando o marketing que aprendeu para fazer o telefone tocar sem parar.</li>
<li><b>2002 a 2006:</b> faculdade de Administração de Empresas (formado em 2006), cursos de marketing pessoal e de falar em público. Abriu o New Pet Shop, divulgado no verso do panfleto da pizzaria.</li>
<li><b>2007 a 2013:</b> lan house, montagem e manutenção de computadores, redes (pós-graduação em redes) e web design. Em 2010, a primeira loja virtual de suplementos, depois loja física e virtual, divulgada no Orkut e, quando chegaram, no Facebook e no Instagram, com fotos e vídeos dos produtos. Em 2013, fechou a lan house e voltou ao Paraguai para abastecer a loja de suplementos, que estava bombando.</li>
<li><b>2014 a 2016:</b> faculdade de Nutrição, nutrição aplicada aos esportes e cálculo de dietas. Montou 7 estandes de suplementos em 7 academias: criava e cuidava do site de cada academia de graça e dividia o lucro com quem vendia lá dentro, na cantina ou na recepção. Na pós-graduação em comércio eletrônico fez o módulo de tráfego orgânico, mas trancou antes do tráfego pago: as vendas com o orgânico iam tão bem que, com os 7 estandes e a faculdade, não sobrava tempo.</li>
<li><b>2016 a 2018:</b> no meio da faculdade de Nutrição, e depois de vários cursos, entre eles o de reeducação alimentar da Fiocruz, aplicado ao esporte, criou o <b>Treinamento de Reeducação Alimentar e Controle de Peso</b>, sempre se apresentando como treinador e nunca como nutricionista. Mesmo assim sofreu perseguição e vieram os processos: naquela época ainda não se separava quem vende um treinamento de quem atende como nutricionista. Os processos fecharam todas as lojas e quebraram a empresa, e ele precisou trancar a faculdade.</li>
<li><b>2017 e 2018: o período mais difícil.</b> Sem nenhuma renda, vivendo só de pequenos bicos de treinamento fora da internet, chegou a comer resto de comida. Morava ao lado de uma pensão, e a cozinheira catava nas mesas as melhores partes que os clientes deixavam, como carne, bife e frango, arrumava tudo e entregava para ele num saco plástico, como uma quentinha. Essa é a história real de um empreendedor.</li>
<li><b>2019 a 2022:</b> com a liberação do advogado para trabalhar como estudante, montou a estrutura na internet e foi obrigado a aprender a parte mais difícil, o tráfego pago, estudando em casa, à noite. O treinamento ganhou a sua página na internet. Com a faculdade trancada também por causa da pandemia, perguntou ao conselho de nutrição por que, em vez de prendê-lo e multá-lo (a multa, na época, era de R$ 15 mil), não lhe davam uma bolsa para terminar a faculdade e continuar ajudando pessoas com obesidade a emagrecer e viver melhor. O pedido foi negado. Continuou trabalhando mesmo com os processos e, em 2021 e 2022, logo depois da pandemia, cumpriu 2 anos assinando no fórum.</li>
<li><b>2022:</b> decidiu usar tudo o que aprendeu para fazer outras empresas venderem: montou a sua agência de marketing digital e começou a atender a RJ Inox, cliente até hoje.</li>
<li><b>Início de 2026:</b> começou um curso de engenharia de inteligência artificial.</li>
<li><b>Meados de 2026:</b> conheceu o Claude Code durante a Copa do Mundo. Desligou a Copa e escolheu o Claude Code. A partir de julho, com sangue nos olhos, passou a colocar em prática o curso de engenharia de IA: das 6 da manhã às 2 da madrugada, programando no VS Code, sem televisão e sem sair de casa, chegando a estourar a cota diária e semanal do Claude Code. Montou a sua estrutura e os seus agentes de IA com o Claude Code, da Anthropic, e ensinou ao seu agente tudo o que ele mesmo fazia em todos os aplicativos que usava. Assim nasceu a Máquina de Vendas Online, criada e automatizada exclusivamente com o Claude Code (modelo Opus 5.5, da Anthropic).</li>
<li><b>2026, o sonho de 30 anos pronto:</b> em novembro de 2026, a <b>Máquina de Vendas Online</b> fica 100% montada: uma agência de marketing digital completa, com um Maestro e uma inteligência artificial orquestrando todos os serviços que uma agência pode prestar aos empreendedores e à sociedade. Publicidade, administração, site e loja online, dropshipping (venda com estoque de terceiros) e atendimento online com agentes no WhatsApp e no chat. Oferecer tudo isso sendo uma pessoa só só se tornou possível com o avanço da inteligência artificial. Hoje ele é o Maestro da EUGÊNCIA e da Máquina de Vendas Online. E o sonho da nutrição esportiva está voltando, com a loja de suplementos.</li>
<li><b>10 anos por 100:</b> de 2016 a 2026, trancado em casa, dia e noite no computador, montando o projeto. Sacrificou 10 anos para avançar 100: consumiu em 10 anos o conhecimento que uma pessoa comum levaria 100 para juntar.</li>
<li><b>Gratidão:</b> aos professores e mestres do marketing digital com quem aprende até hoje. Os que mais o impactaram: Érico Rocha, o pontapé inicial; depois, no tráfego pago, Pedro Sobral, Ladeirinha e Tiago Tessmann; e, por último, em 2020, Pablo Marçal.</li>
<li><b>O próximo passo: o nosso marketplace, do Brasil para o mundo.</b> Um marketplace que traz para dentro fornecedores do Brasil, da China e do mundo inteiro que queiram fazer parceria com a gente: fábricas da China, distribuidores chineses com depósitos em São Paulo, sites de comércio eletrônico de importação e exportação e, a partir de janeiro, fábricas nacionais de eletrodomésticos e de móveis, que já estão prontas para a parceria. Do outro lado, um time de revendedores e influenciadores no Brasil, gerando emprego e renda: eles recebem toda a nossa estrutura na mão (a loja, o aplicativo e o dropshipping prontos), só fazem o conteúdo e divulgam, e o pedido vai direto para o fornecedor, que entrega ao cliente. A página para os afiliados se associarem já está pronta. O objetivo é crescer no Brasil e depois expandir para o resto do mundo: fornecedores do mundo todo entrando no nosso sistema e os nossos vendedores ofertando tudo para o mercado mundial.</li>
<li><b>Por que contar agora:</b> esta história está sendo contada durante a trajetória, do zero até a riqueza e o primeiro milhão, e não depois. Deus está com ele, deu a permissão, sabe das suas necessidades e do que ele é capaz. O avanço não para.</li>
</ul></div>
<p class="lead" style="margin-top:18px;">Tudo isso forma o <b style="color:var(--mvo-text);">ecossistema Máquina de Vendas Online</b>: o aplicativo, os serviços e o time, juntos com um só objetivo, que é <b style="color:var(--mvo-text);">facilitar a vida do empreendedor</b>.</p>
</div></section>

<section id="missao"><div class="wrap">
<span class="kicker">Nossa missão</span>
<h2>Transformar empresários offline em empresários online</h2>
<p class="lead">Digitalizar a sua empresa: fazer ela ser vista na internet, ter presença digital e virar uma empresa digital que recebe clientes todos os dias. Para isso, a Máquina de Vendas Online trabalha em <b style="color:var(--mvo-text);">4 pilares</b>:</p>
<div class="grid g3">
<div class="card b-blue"><div class="ico">📱</div><h3>1. A ferramenta: o aplicativo</h3><p>O aplicativo Máquina de Vendas Online, o produto digital que concentra tudo da sua empresa num lugar só. E o treinamento para você e a sua equipe aprenderem a usar.</p></div>
<div class="card b-green"><div class="ico">🎨</div><h3>2. Criação de conteúdo e tráfego orgânico</h3><p>Social media de verdade: imagens, banners e vídeos incríveis feitos com IA e no Cut Estúdio, publicados nas suas redes todos os dias.</p></div>
<div class="card b-violet"><div class="ico">🌐</div><h3>3. Presença digital</h3><p>Redes sociais funcionando e, quando a sua empresa precisa, site e loja online no seu domínio. A sua empresa aparece para quem procura.</p></div>
</div>
<div class="card b-accent" style="margin-top:14px;border-width:3px;">
<div class="ico">🚀</div>
<h3 style="font-size:1.45rem;">4. Tráfego pago: o pilar que impulsiona o seu negócio</h3>
<p style="font-size:1.05rem;">É aqui que as vendas aceleram. O nosso <b style="color:var(--mvo-text);">gestor de tráfego</b> cria, configura e acompanha as campanhas de anúncio da sua empresa no Meta Ads (Facebook e Instagram), TikTok Ads e Google Ads, sempre focadas no objetivo do seu negócio. Ele decide qual campanha fazer, para qual público e quanto investir em cada uma, e acompanha os resultados todos os dias. É o trabalho mais difícil para o empresário fazer sozinho, e está incluído em <b style="color:var(--mvo-text);">todos os planos</b>.</p>
<div class="btns" style="margin-top:12px;"><a class="btn orange" href="<?php echo esc_url(home_url('/gestao-de-trafego/')); ?>">📈 Ver como funciona a gestão de tráfego</a><a class="btn" href="#trafego">👇 Resumo aqui embaixo</a></div>
</div>
</div></section>

<section id="trafego"><div class="wrap">
<span class="kicker">Pilar 4 em detalhe · o que impulsiona as vendas</span>
<h2>🚀 Tráfego pago com gestor de tráfego + tráfego orgânico</h2>
<p class="lead">É assim que uma empresa recebe clientes pela internet todos os dias. As redes sociais bem cuidadas fazem as pessoas confiarem na sua empresa (<b style="color:var(--mvo-text);">tráfego orgânico</b>). Os anúncios levam a sua empresa até quem quer comprar (<b style="color:var(--mvo-text);">tráfego pago</b>). Na Máquina de Vendas Online você tem os dois, e o nosso gestor de tráfego cuida dos seus anúncios.</p>
<div class="grid g2">
<div class="card b-green"><div class="ico">🌱</div><h3>Tráfego orgânico</h3>
<ul class="check">
<li><b>Postagens todos os dias:</b> post, Reels, carrossel e Stories com imagens e vídeos feitos por IA.</li>
<li><b>Um texto certo para cada rede</b> e agendamento nos melhores horários.</li>
<li><b>Relatórios das redes:</b> seguidores, curtidas, comentários e engajamento.</li>
</ul></div>
<div class="card b-accent"><div class="ico">🎯</div><h3>Tráfego pago: o nosso gestor de tráfego</h3>
<ul class="check">
<li><b>Campanhas nos gerenciadores de anúncio:</b> Meta Ads (Facebook e Instagram), TikTok Ads e Google Ads, conforme o plano.</li>
<li><b>A campanha certa e o investimento certo:</b> qual campanha fazer, para qual público e quanto colocar em cada uma.</li>
<li><b>Acompanhamento todo dia:</b> trocamos o anúncio que cansou e reforçamos o que traz cliente.</li>
<li><b>Mais conversas no WhatsApp:</b> o cliente toca no anúncio e já fala com a sua empresa.</li>
</ul></div>
</div>
<div class="grid g3" style="margin-top:14px;">
<div class="card b-gold"><div class="ico">🧭</div><h3>O mais difícil, a gente faz</h3><p>Saber qual campanha fazer, quanto investir e quando mudar é o que mais trava o empresário. Essas decisões ficam com o nosso gestor de tráfego.</p></div>
<div class="card b-blue"><div class="ico">🧪</div><h3>Estratégias que funcionam</h3><p>Campanhas de mensagens no WhatsApp, tráfego para a sua loja, remarketing, teste de anúncios e campanhas de datas comemorativas.</p></div>
<div class="card b-violet"><div class="ico">📒</div><h3>Transparência total</h3><p>Relatório com conversas e custo por conversa, e o diário dos seus anúncios no app. Nenhuma mudança que gaste dinheiro sai sem a revisão do nosso time.</p></div>
</div>
<div class="btns" style="margin-top:18px;"><a class="btn orange" href="<?php echo esc_url(home_url('/gestao-de-trafego/')); ?>">👉 Ver como funciona a gestão de tráfego</a></div>
</div></section>

<section id="aplicativo"><div class="wrap">
<span class="kicker">O aplicativo</span>
<h2>O que é o aplicativo Máquina de Vendas Online</h2>
<p class="lead">É o aplicativo que nós usamos todos os dias com as empresas que atendemos. Nele, a sua empresa faz todo o marketing pelo celular: pede o conteúdo, aprova, publica nas redes, anuncia e acompanha os resultados, com os nossos robôs de inteligência artificial fazendo o trabalho pesado. <b style="color:var(--mvo-text);">No Treinamento Máquina de Vendas Online, nós ensinamos você a operar cada nível do aplicativo</b>, do primeiro post até a sua loja online e o seu próprio aplicativo.</p>
<div class="grid g3">
<div class="card b-green"><div class="ico">🎯</div><h3>Objetivo: clientes todos os dias</h3><p>Sua empresa aparecendo nas redes e nos anúncios para quem quer comprar, todos os dias, sem parar.</p></div>
<div class="card b-blue"><div class="ico">⏱️</div><h3>Objetivo: economizar tempo</h3><p>Banner, vídeo, texto e publicação saem do mesmo lugar, em minutos. Você cuida do negócio enquanto os robôs trabalham.</p></div>
<div class="card b-gold"><div class="ico">🕹️</div><h3>Objetivo: você no controle</h3><p>Nada é publicado sem a sua aprovação, e os números da sua empresa ficam na palma da mão.</p></div>
</div>
</div></section>


<section id="recursos"><div class="wrap">
<span class="kicker">Dentro do aplicativo</span>
<h2>Tudo o que você faz no app</h2>
<p class="lead">É isso que você aprende a usar no treinamento, passo a passo.</p>
<div class="grid g2">
<ul class="check">
<li><b>Pedir o seu conteúdo:</b> mande fotos e vídeos, escreva o que quer ou escolha um pedido pronto. Não precisa saber design.</li>
<li><b>Banners e imagens por IA:</b> os robôs criam banners profissionais a partir das suas fotos ou do zero.</li>
<li><b>Vídeos com narração e música:</b> inclusive vídeos com movimento real, de até 90 segundos.</li>
<li><b>A sua própria voz:</b> grave a narração no app, ou use a voz do seu vídeo, e ela entra no vídeo pronto.</li>
<li><b>Um texto diferente para cada rede:</b> os robôs escrevem a legenda certa para cada rede social.</li>
<li><b>Post, Reels, Carrossel e Stories:</b> escolha os formatos e publique em todos de uma vez.</li>
</ul>
<ul class="check">
<li><b>Aprovação simples:</b> veja tudo antes, exclua o que não gostar e publique com um toque.</li>
<li><b>Publicação nas redes:</b> Facebook, Instagram, YouTube e outras, direto do app.</li>
<li><b>Agendamento e calendário:</b> deixe os posts programados para os melhores horários.</li>
<li><b>Relatórios:</b> seguidores, curtidas, comentários, engajamento e o resultado dos anúncios.</li>
<li><b>Gestor de tráfego:</b> campanhas no Meta Ads, TikTok Ads e Google Ads, conforme o plano, criadas e acompanhadas pelo nosso time.</li>
<li><b>Diário dos anúncios:</b> tudo que foi feito nos seus anúncios, com data, e dicas de estratégia todos os dias.</li>
<li><b>Chat com os robôs:</b> tire dúvidas e faça pedidos a qualquer hora, direto no app.</li>
<li><b>Cut Estúdio:</b> edite as suas fotos e vídeos no próprio app, no mesmo jeito do CapCut.</li>
</ul>
</div>
<div class="card b-accent" style="margin-top:14px;border-width:3px;"><div class="ico">🎯</div><h3 style="font-size:1.3rem;">Destaque: o seu gestor de tráfego dentro do app</h3><p style="font-size:1.02rem;">Os vídeos e banners que você cria viram anúncios. O nosso gestor de tráfego monta as campanhas, os grupos de anúncios e os anúncios no gerenciador do Meta, TikTok e Google, define o público e o orçamento de cada um e acompanha tudo todos os dias. Você vê no app as conversas que chegaram no WhatsApp, o custo de cada uma e o diário de tudo que foi feito.</p><div class="btns" style="margin-top:10px;"><a class="btn orange" href="<?php echo esc_url(home_url('/gestao-de-trafego/')); ?>">📈 Saiba mais sobre a gestão de tráfego</a></div></div>
</div></section>

<section id="cut-estudio"><div class="wrap">
<span class="kicker">Novo no aplicativo</span>
<h2>✂️ Cut Estúdio: o editor de foto e vídeo da sua empresa</h2>
<p class="lead">Quem já usa o CapCut se sente em casa: as mesmas abas e os botões no mesmo lugar (Editar, Modelos, Lab. de IA, Projetos). A diferença é que, no Cut Estúdio, o que você cria vai direto para a aprovação e é publicado nas redes da sua empresa, com o texto certo para cada rede. <b style="color:var(--mvo-text);">No treinamento, ensinamos você e a sua equipe a usar cada ferramenta.</b></p>
<div class="grid g3">
<div class="card b-accent"><div class="ico">🎬</div><h3>Estúdio de vídeo</h3><p>A sua foto vira vídeo com movimento de verdade, narração e música. Ou junte várias fotos num vídeo com transições.</p></div>
<div class="card b-blue"><div class="ico">✂️</div><h3>Editor de vídeo</h3><p>Corte o trecho que quer, mude a velocidade, faça câmera super lenta, tire a tremedeira do vídeo e coloque música, na hora.</p></div>
<div class="card b-gold"><div class="ico">🎨</div><h3>Estúdio de design</h3><p>Banners prontos a partir das suas fotos, um design bonito a partir de uma frase e texto escrito em cima da foto.</p></div>
<div class="card b-green"><div class="ico">🖼️</div><h3>Estúdio de imagem</h3><p>Crie imagens com inteligência artificial e aprimore a luz, a cor e a nitidez das suas fotos com um toque.</p></div>
<div class="card b-violet"><div class="ico">🧪</div><h3>Lab. de IA</h3><p>"O que vamos criar hoje?" Conte a sua ideia, anexe fotos ou vídeos e os robôs criam o conteúdo para você.</p></div>
<div class="card b-pink"><div class="ico">✨</div><h3>Modelos prontos</h3><p>Efeitos de comercial de marca grande para o seu produto: toque de luxo, respingo de impacto, caindo com confete e muito mais.</p></div>
<div class="card b-blue"><div class="ico">📐</div><h3>Tamanho certo para cada rede</h3><p>Deixe a foto ou o vídeo no formato de Reels, Stories, feed ou YouTube sem cortar nada.</p></div>
<div class="card b-accent"><div class="ico">📚</div><h3>Edição em lote</h3><p>Mande várias fotos de uma vez e receba um banner diferente para cada uma.</p></div>
<div class="card b-gold"><div class="ico">🌓</div><h3>Do seu jeito</h3><p>Tema claro ou escuro, e você vê na hora quantas imagens e vídeos ainda restam no seu plano este mês.</p></div>
</div>
<div class="btns" style="margin-top:18px;"><a class="btn orange" href="<?php echo esc_url(home_url('/cut-estudio/')); ?>">👉 Ver tudo o que o Cut Estúdio faz</a></div>
</div></section>

<section id="niveis"><div class="wrap">
<span class="kicker">Os níveis do treinamento</span>
<h2>Cada plano é um nível que você aprende a operar</h2>
<p class="lead">Você começa no primeiro nível e vai subindo junto com a sua empresa. Em cada nível, a gente treina você nas ferramentas novas que foram liberadas.</p>
<div class="grid g3">
<div class="card b-green"><div class="ico">1️⃣</div><h3>Iniciante</h3><p>O básico bem feito: pedidos, aprovação, Facebook e Instagram, relatórios e os primeiros anúncios no Meta Ads.</p></div>
<div class="card b-blue"><div class="ico">2️⃣</div><h3>Profissional</h3><p>O app com a cara da sua empresa, mais redes, agendamento nos melhores horários e anúncios no TikTok Ads.</p></div>
<div class="card b-gold"><div class="ico">3️⃣</div><h3>Especialista</h3><p>Anúncios também no Google Ads, 5 redes sociais, mais imagens e vídeos e agendamento ilimitado.</p></div>
<div class="card b-violet"><div class="ico">4️⃣</div><h3>Personalizado</h3><p>Site e loja online no seu domínio, dropshipping e tudo que a sua empresa precisar, sob medida.</p></div>
<div class="card b-pink"><div class="ico">5️⃣</div><h3>Treinamento Criação de Aplicativos</h3><p>Você aprende a criar o seu próprio aplicativo, o seu produto digital, e a vender aplicativos para outras empresas.</p></div>
</div>
</div></section>

<section id="como-funciona"><div class="wrap">
<span class="kicker">Como funciona</span>
<h2>Do primeiro plano até a empresa crescendo</h2>
<p class="lead">O treinamento é a sua entrada no nosso ecossistema: você aprende o nosso método e as ferramentas do aplicativo, passo a passo.</p>
<div class="steps">
<div class="step"><h3>Escolha o seu plano</h3><p>Comece pelo plano que cabe no seu momento. Dá para começar com R$ 100 por mês.</p></div>
<div class="step"><h3>A gente treina você</h3><p>Ensinamos você e a sua equipe a usar o aplicativo, o Cut Estúdio e o nosso método, e a digitalizar a sua empresa.</p></div>
<div class="step"><h3>Sua empresa cresce</h3><p>Com mais clientes chegando, você sobe de plano e libera mais recursos quando precisar.</p></div>
</div>
</div></section>

<section id="estrategias"><div class="wrap">
<span class="kicker">O que o aplicativo faz</span>
<h2>As estratégias da máquina, funcionando no app</h2>
<p class="lead">Uma ajuda a outra: quem vê o seu anúncio visita as suas redes, conhece a sua loja e compra.</p>
<div class="grid g2">
<?php foreach ($estrategias as $i => $e) { ?><div class="card <?php echo $cores[$i]; ?>"><div class="ico"><?php echo $e[0]; ?></div><h3><?php echo esc_html($e[1]); ?></h3><p><?php echo esc_html($e[2]); ?></p></div><?php } ?>
</div>
</div></section>

<section id="planos"><div class="wrap">
<span class="kicker">Planos</span>
<h2>Escolha o seu plano</h2>
<p class="lead">Valores por mês. Comece no Iniciante e suba de plano quando a sua empresa crescer.</p>
<div class="card b-accent chooser">
<form action="https://app.maquinadevendasonline.com.br/pagar/iniciante" method="get" target="_blank" onsubmit="this.action='https://app.maquinadevendasonline.com.br/pagar/'+this.querySelector('select').value;">
<label for="mvo-plano">Qual plano você quer?</label>
<select id="mvo-plano">
<?php foreach ($planos as $i => $p) { ?><option value="<?php echo array('iniciante','profissional','especialista','personalizado','treinamento')[$i]; ?>"><?php echo esc_html($p['nome'] . ' - R$ ' . $p['preco'] . ' por mês'); ?></option><?php } ?>
</select>
<button type="submit" class="btn orange">💳 Pagar agora e acessar o aplicativo</button>
</form>
</div>
<div class="grid g3">
<?php foreach ($planos as $i => $p) { ?><div class="card plan <?php echo $plan_cores[$i]; ?>">
<img class="plan-img" src="<?php echo esc_url($url($p['img'], 'medium_large')); ?>" alt="<?php echo esc_attr($p['nome']); ?>" />
<h3><?php echo esc_html($p['nome']); ?></h3>
<p><?php echo esc_html($p['frase']); ?></p>
<div class="price">R$ <?php echo $p['preco']; ?> <small>por mês</small></div>
<ul class="check"><?php foreach ($p['itens'] as $it) echo '<li>' . esc_html($it) . '</li>'; ?></ul>
<?php $slug = array('iniciante','profissional','especialista','personalizado','treinamento')[$i]; ?>
<a href="https://app.maquinadevendasonline.com.br/pagar/<?php echo $slug; ?>" target="_blank" rel="noopener" style="display:flex;align-items:center;gap:12px;background:#fff;color:#111;border-radius:14px;padding:10px;text-decoration:none;margin:12px 0;"><img src="https://app.maquinadevendasonline.com.br/img/qr/pagar-<?php echo $slug; ?>.svg" alt="QR Code para pagar o <?php echo esc_attr($p['nome']); ?>" width="120" height="120" style="width:120px;height:120px;display:block;flex-shrink:0;" /><span style="display:grid;gap:5px;"><span style="font-weight:900;font-size:1.05rem;line-height:1.3;"><span style="font-size:1.5rem;vertical-align:-3px;">📱</span> Aponte a câmera e pague agora.</span><small style="font-weight:700;color:#333;font-size:.88rem;">⚡ Acesso imediato · Pix, cartão ou boleto</small></span></a>
<a class="btn orange" href="https://app.maquinadevendasonline.com.br/pagar/<?php echo $slug; ?>" target="_blank" rel="noopener">💳 Pagar agora</a>
</div><?php } ?>
</div>
</div></section>

<?php if ($times) { $total = 0; $reserva = 0; foreach ($times as $g) foreach ($g['itens'] as $it) { if (!empty($it['instalado'])) $total++; else $reserva++; } ?>
<section id="time"><div class="wrap">
<span class="kicker">Os funcionários da EUGÊNCIA</span>
<h2>🤖 Nosso time de agentes de IA</h2>
<p class="lead">É esse time que trabalha por trás de cada plano, regido pelo Maestro e coordenado pelo agente gerente. Cada agente é especialista em uma área e já está ativo no aplicativo, trabalhando na sua empresa. Outros <?php echo $reserva; ?> agentes ficam na reserva, prontos para entrar quando a sua empresa precisar.</p>
<img class="hero-img" src="<?php echo esc_url($url('time-agentes-ia.jpg')); ?>" alt="Time de agentes de IA da EUGÊNCIA" style="margin:8px 0 18px;border-color:var(--mvo-blue);" />
<div class="price-row"><span class="pill green"><?php echo $total; ?> agentes ativos</span><span class="pill blue"><?php echo count($times); ?> áreas de especialidade</span><span class="pill green" style="background:rgba(255,196,0,.15);color:#ffc400;border-color:#ffc400;">+ <?php echo $reserva; ?> na reserva</span></div>
<div class="grid g2">
<?php foreach ($times as $g) { $it = array_filter($g['itens'], function ($x) { return !empty($x['instalado']); }); if (!$it) continue; ?>
<div class="card" style="border-color:<?php echo esc_attr($g['cor']); ?>;"><h3><?php echo esc_html($g['area']); ?> <small style="color:var(--mvo-muted);font-weight:600;">(<?php echo count($it); ?>)</small></h3><p><?php echo esc_html(implode(' · ', array_map(function ($x) { return $x['emoji'] . ' ' . $x['nome']; }, $it))); ?></p></div>
<?php } ?>
</div>
</div></section>
<?php } ?>

<section id="suporte"><div class="wrap">
<div class="grid g2" style="align-items:center;">
<img src="<?php echo esc_url($url('support-robot-cutout.png', 'medium_large')); ?>" alt="Robô do chat de suporte" style="max-width:320px;margin:0 auto;border-radius:22px;" />
<div>
<span class="kicker">Você nunca fica sozinho</span>
<h2>Suporte de gente e de robô</h2>
<p class="lead">Dúvida sobre o app ou sobre o seu plano? Pergunte direto no aplicativo e nossos robôs respondem na hora. Precisa de uma pessoa? O próprio Maestro, o Franklin, atende você no WhatsApp.</p>
<a class="btn" href="<?php echo esc_url($wa); ?>" target="_blank" rel="noopener">💬 Falar no WhatsApp</a>
</div>
</div>
</div></section>

<section id="clientes"><div class="wrap">
<span class="kicker">Clientes</span>
<h2>Algumas empresas que confiam no nosso trabalho</h2>
<div class="gallery" style="margin-top:18px;">
<?php foreach ($empresas as $f => $alt) { ?><img src="<?php echo esc_url($url($f, 'medium_large')); ?>" alt="<?php echo esc_attr($alt); ?>" /><?php } ?>
</div>
</div></section>

<section id="alunos"><div class="wrap">
<span class="kicker">Resultados</span>
<h2>Alunos: casos reais</h2>
<div class="gallery" style="margin-top:18px;">
<?php foreach ($alunos as $f => $leg) { ?><figure><img src="<?php echo esc_url($url($f, 'medium_large')); ?>" alt="<?php echo esc_attr($leg); ?>" /><figcaption><?php echo esc_html($leg); ?></figcaption></figure><?php } ?>
</div>
</div></section>

<div class="final"><div class="wrap">
<h2>Vamos colocar a sua máquina de vendas para funcionar?</h2>
<p>Tráfego orgânico, tráfego pago com gestor de tráfego e o Cut Estúdio, a partir de R$ 100 por mês. Suba de plano quando quiser. Qualquer dúvida, nos chame agora no WhatsApp.</p>
<div class="btns"><a class="btn orange" href="#planos">👆 Escolher meu plano</a><a class="btn" href="<?php echo esc_url($wa); ?>" target="_blank" rel="noopener">💬 Falar no WhatsApp</a></div>
</div></div>
</div>
<?php
$html = preg_replace('/\n\s*/', '', ob_get_clean());

// Produto: mesma história, sem o bloco de planos (a página do produto já tem a caixinha "Plano")
$desc = preg_replace('#<section id="planos">.*?</section>#s', '', $html);
$desc = str_replace('href="#planos"', 'href="' . esc_url(get_permalink($pid)) . '"', $desc);
$product = wc_get_product($pid);
$product->set_description($desc);
$product->save();

$page = get_page_by_path('treinamento-maquina-de-vendas-online');
$content = '<!-- wp:group {"align":"full","layout":{"type":"default"}} --><div class="wp-block-group alignfull"><!-- wp:html -->' . $html . '<!-- /wp:html --></div><!-- /wp:group -->';
$page_id = wp_insert_post(array('ID' => $page ? $page->ID : 0, 'post_type' => 'page', 'post_status' => 'publish', 'post_title' => 'Treinamento Máquina de Vendas Online', 'post_name' => 'treinamento-maquina-de-vendas-online', 'post_content' => $content));
update_post_meta($page_id, '_wp_page_template', 'page-no-title');

echo "produto: " . get_permalink($pid) . " (opções: " . count($var_ids) . ")\npagina: " . get_permalink($page_id) . "\nrobôs: " . count($times) . " áreas\n";
