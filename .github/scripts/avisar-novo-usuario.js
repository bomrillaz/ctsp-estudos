/* Avisa o admin por push quando alguém se cadastra — Prontidão · CBMRS (b103).
   Roda no GitHub Actions, agendado. Lê usuarios/ via firebase-admin (ignora as regras),
   compara com o carimbo salvo em sistema/avisoNovoUsuario/ultimoTs e manda 1 push pro
   uid admin cobrindo TODOS os cadastros novos desde o último disparo (não 1 por usuário).

   b115: também mantém uidsConhecidos/ em dia (regra do RTDB v14 depende disso — ver
   materiais/entregas/planos/PLANO_correcao_seguranca.md, seção S1-fix+S2-fix).

   b116/etapa2 (S6): também avisa o admin 3 dias antes de cada `cob.prox` vencer — a rede
   de proteção do portão que agora expira sozinho na regra do RTDB (carência de 3 dias).
   NÃO é o portão: se este aviso falhar ou não rodar, o acesso cai do mesmo jeito quando a
   carência esgotar. Idempotente por `sistema/avisoVencimento/<uid>` = o `cob.prox` já
   avisado — se a pessoa renovar, o `prox` muda e o aviso pode disparar de novo no ciclo
   seguinte. Só olha planos pagos (`cob.prox`); trial não tem esse campo e não é avisado
   aqui (o "novo cadastro" já avisa o início do prazo).

   b117: gatilho pra reabrir a decisão de bot-protection (ver
   decisoes/recaptcha-nao-implementado-agora-falta-backend.md) — LIMIAR_CADASTRO_MASSA
   cadastros novos NUMA SÓ EXECUÇÃO (janela de ~20min, o cron deste workflow) já foge do
   padrão orgânico do projeto (poucos usuários reais, crescimento é por indicação). Não
   bloqueia nada sozinho — só marca o push pro admin com 🚨 pra ele decidir se revisita a
   decisão. Não cobre "spam" qualitativo (conta de aparência falsa mas cadastro isolado) —
   esse sinal continua dependendo do João notar no painel.

   Secrets: FIREBASE_SERVICE_ACCOUNT (mesmo já usado por enviar-push.js) e ADMIN_UID
   (b220 — antes vivia em texto puro neste arquivo, público).
   databaseURL é público (já vive no index.html). */

const admin = require('firebase-admin');
const crypto = require('crypto');

let svc;
try {
  svc = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '');
} catch (_) {
  console.error('FIREBASE_SERVICE_ACCOUNT ausente ou não é JSON válido.');
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(svc),
  databaseURL: 'https://ctsp-estudos-default-rtdb.firebaseio.com'
});

const db = admin.database();
const msg = admin.messaging();

// b220 (PS1): saiu do texto puro (este arquivo é público) — vem do secret ADMIN_UID
// do GitHub Actions, mesmo padrão do FIREBASE_SERVICE_ACCOUNT.
const ADMIN_UID = process.env.ADMIN_UID;
if (!ADMIN_UID) { console.error('ADMIN_UID ausente (configurar secret no GitHub Actions).'); process.exit(1); }
const CURSOR_REF = 'sistema/avisoNovoUsuario/ultimoTs';
const VENC_MARCAS_REF = 'sistema/avisoVencimento';
const VENC_JANELA_MS = 3 * 86400000; // mesma carência de 3 dias da regra do RTDB (S6)
const LINK = 'https://bomrillaz.github.io/ctsp-estudos/';
const LIMIAR_CADASTRO_MASSA = 3; // b117: gatilho do bot-protection, ver comentário no topo

// b323 A1: excluir a conta e cadastrar o mesmo e-mail (ou apelido +N) renovava o teste grátis sem fim. Guarda um HMAC do
// e-mail normalizado (nunca o e-mail) ligado ao 1º criadoEm, em sistema/ (nenhum cliente lê). Conta nova com hash conhecido
// recebe o criadoEm antigo. Quem tem `cob` e o admin nunca são alterados; revogado que volta só gera aviso ao João.
// Teto: até o próximo disparo (~10 min) a conta nova acessa; conta criada e apagada entre dois disparos não é registrada.
const TESTE_REF = 'sistema/testeGratisEmail';

function normalizarEmail(email) {
  const [local, dominio] = String(email || '').trim().toLowerCase().split('@');
  if (!local || !dominio) return '';
  const gmail = dominio === 'gmail.com' || dominio === 'googlemail.com';
  const base = local.split('+')[0];
  return (gmail ? base.replace(/\./g, '') + '@gmail.com' : base + '@' + dominio);
}

async function barrarTesteRepetido(usuarios, agora) {
  const segredo = process.env.HASH_TESTE_SEGREDO;
  if (!segredo || segredo.length < 32) { console.log('A1: HASH_TESTE_SEGREDO ausente ou curto, teste repetido não conferido.'); return []; }
  const estado = (await db.ref(TESTE_REF).get()).val() || {};
  const visto = estado.uid || {}, primeiro = estado.hash || {}, revogados = estado.revogado || {};
  const desde = estado.desde || agora;   // contas anteriores à 1ª execução só são registradas, nunca alteradas
  const up = {};
  if (!estado.desde) up[TESTE_REF + '/desde'] = desde;

  // E-mail vem do Auth (o campo em usuarios/ pode faltar ou ser escolhido por quem chama a API direto).
  const faltam = Object.keys(usuarios).filter((uid) => !visto[uid]);
  const novos = [];
  for (let i = 0; i < faltam.length; i += 100) {
    const r = await admin.auth().getUsers(faltam.slice(i, i + 100).map((uid) => ({ uid })));
    for (const a of r.users) {
      const n = normalizarEmail(a.email);
      if (!n) continue;
      visto[a.uid] = crypto.createHmac('sha256', segredo).update(n).digest('hex');
      up[TESTE_REF + '/uid/' + a.uid] = visto[a.uid];
      novos.push(a.uid);
    }
  }
  for (const [uid, u] of Object.entries(usuarios)) {
    if (u && u.revogadoEm && visto[uid] && !revogados[visto[uid]]) {
      revogados[visto[uid]] = true;
      up[TESTE_REF + '/revogado/' + visto[uid]] = true;
    }
  }

  const avisos = [], criado = (uid) => Number((usuarios[uid] || {}).criadoEm) || 0;
  for (const uid of novos.sort((a, b) => criado(a) - criado(b))) {
    const u = usuarios[uid] || {}, h = visto[uid], antes = primeiro[h];
    if (typeof u.criadoEm !== 'number') continue;
    if (!antes || u.criadoEm < antes) { primeiro[h] = u.criadoEm; up[TESTE_REF + '/hash/' + h] = u.criadoEm; continue; }
    if (u.criadoEm === antes || u.criadoEm <= desde || u.admin === true || u.cob) continue;
    if (revogados[h]) { avisos.push({ uid, tipo: 'revogado' }); continue; }
    const res = await db.ref('usuarios/' + uid).transaction((cur) => {
      if (cur === null) return cur;                 // conta apagada no meio: não recria nada
      if (cur.cob || cur.admin === true) return;    // virou pagante: não mexer
      cur.criadoEm = antes;
      return cur;
    });
    if (res.committed && res.snapshot.exists()) avisos.push({ uid, tipo: 'repetido' });
  }
  // Grava as marcas só DEPOIS da correção: falha no meio = refaz no próximo disparo.
  if (Object.keys(up).length) await db.ref().update(up);
  return avisos;
}

(async () => {
  const [usuariosSnap, cursorSnap, tokensSnap, uidsConhecidosSnap, vencMarcasSnap] = await Promise.all([
    db.ref('usuarios').get(),
    db.ref(CURSOR_REF).get(),
    db.ref('push/' + ADMIN_UID).get(),
    db.ref('uidsConhecidos').get(),
    db.ref(VENC_MARCAS_REF).get()
  ]);

  const usuarios = usuariosSnap.val() || {};
  const ultimoTs = cursorSnap.val() || 0;
  const agora = Date.now();

  // b115 (correção S1/S2 do RTDB): marca "este UID já existiu" para a base INTEIRA, toda
  // execução. NUNCA usar a lista `novos` (filtrada pelo cursor) aqui — se usar, a marca
  // para de se renovar depois da carga inicial e o ataque de apagar-e-recriar o próprio
  // nó (que reabre o trial) volta a passar para qualquer conta fora da janela do cursor.
  const uidsConhecidos = uidsConhecidosSnap.val() || {};
  const todosUids = Object.keys(usuarios);
  const faltantes = todosUids.filter((uid) => !(uid in uidsConhecidos));
  if (faltantes.length) {
    const updates = {};
    for (const uid of faltantes) {
      const u = usuarios[uid];
      updates['uidsConhecidos/' + uid] = (u && typeof u.criadoEm === 'number') ? u.criadoEm : agora;
    }
    await db.ref().update(updates);
    console.log('uidsConhecidos: marcados', faltantes.length, 'novo(s) de', todosUids.length, 'usuario(s) total.');
  }
  // Asserção de contagem: se isto falhar, a fonte de todosUids virou algo filtrado (ex.:
  // a lista `novos`) e a marca deixou de cobrir a base inteira — aborta sem notificar.
  const marcadosAgora = todosUids.filter((uid) => uid in uidsConhecidos || faltantes.includes(uid)).length;
  if (marcadosAgora !== todosUids.length) {
    console.error(`uidsConhecidos inconsistente: ${marcadosAgora} marcado(s) != ${todosUids.length} usuario(s) total.`);
    process.exit(1);
  }

  const novos = Object.entries(usuarios)
    .filter(([uid, u]) => uid !== ADMIN_UID && u && typeof u.criadoEm === 'number' && u.criadoEm > ultimoTs)
    .sort((a, b) => a[1].criadoEm - b[1].criadoEm);

  // b116/etapa2: quem tem `cob.prox` dentro da janela de 3 dias e ainda não foi avisado
  // PARA ESSE `prox` exato. Marcar por valor de `prox` (não só por uid) é o que permite
  // avisar de novo depois de uma renovação, sem precisar limpar a marca na mão.
  const vencMarcas = vencMarcasSnap.val() || {};
  const vencendo = Object.entries(usuarios).filter(([uid, u]) => {
    const prox = u && u.cob && u.cob.prox;
    if (typeof prox !== 'number') return false;
    const faltam = prox - agora;
    if (faltam < 0 || faltam > VENC_JANELA_MS) return false;
    return vencMarcas[uid] !== prox;
  });

  // Falha aqui não pode segurar os avisos de cadastro e vencimento.
  let testes = [];
  try { testes = await barrarTesteRepetido(usuarios, agora); }
  catch (e) { console.error('A1: conferência de teste repetido falhou:', e && e.message); }
  console.log('A1: teste repetido corrigido:', testes.filter((t) => t.tipo === 'repetido').length, '· revogado de volta:', testes.filter((t) => t.tipo === 'revogado').length);

  if (!novos.length && !vencendo.length && !testes.length) {
    console.log('Nenhum cadastro novo nem vencimento próximo desde', new Date(ultimoTs).toISOString());
    process.exit(0);
  }

  const tokensNode = tokensSnap.val() || {};
  const tokens = Object.keys(tokensNode)
    .filter((k) => k !== '_agenda')
    .map((k) => tokensNode[k] && tokensNode[k].token)
    .filter(Boolean);

  if (novos.length) {
    const nomes = novos.map(([, u]) => u.nome || u.email || 'usuário').slice(0, 5);
    const massa = novos.length >= LIMIAR_CADASTRO_MASSA;
    const corpo = (novos.length === 1
      ? nomes[0] + ' acabou de se cadastrar.'
      : novos.length + ' cadastros novos: ' + nomes.join(', ') + (novos.length > 5 ? '…' : '') + '.')
      + (massa ? ' 🚨 Volume fora do padrão — reavaliar bot-protection?' : '');
    const titulo = massa ? '🚨 Prontidão · possível cadastro em massa' : 'Prontidão · novo cadastro';
    if (massa) console.log('ALERTA cadastro em massa:', novos.length, 'cadastros numa só execução (limiar', LIMIAR_CADASTRO_MASSA + ').');
    if (!tokens.length) {
      // b166: log do Actions em repo PUBLICO -- imprimir contagem, nunca nome/e-mail de assinante.
      console.log('Sem token de push do admin cadastrado — nada a enviar. Cadastros novos:', novos.length);
    } else {
      const resp = await msg.sendEachForMulticast({
        tokens,
        data: { title: titulo, body: corpo, icon: 'assets/icon-192.png', link: LINK }
      });
      console.log('Push admin (cadastro) — sucesso:', resp.successCount, '· falha:', resp.failureCount);
    }
  }

  if (vencendo.length) {
    const nomesVenc = vencendo.map(([, u]) => u.nome || u.email || 'usuário').slice(0, 5);
    const corpoVenc = vencendo.length === 1
      ? nomesVenc[0] + ' vence em até 3 dias.'
      : vencendo.length + ' vencendo em até 3 dias: ' + nomesVenc.join(', ') + (vencendo.length > 5 ? '…' : '') + '.';
    if (!tokens.length) {
      // b166: idem -- contagem, nunca nome/e-mail (ver comentario acima).
      console.log('Sem token de push do admin cadastrado — nada a enviar. Vencendo:', vencendo.length);
    } else {
      const resp = await msg.sendEachForMulticast({
        tokens,
        data: { title: 'Prontidão · vencimento próximo', body: corpoVenc, icon: 'assets/icon-192.png', link: LINK }
      });
      console.log('Push admin (vencimento) — sucesso:', resp.successCount, '· falha:', resp.failureCount);
    }
  }

  if (testes.length && tokens.length) {
    const nome = (uid) => (usuarios[uid] && (usuarios[uid].nome || usuarios[uid].email)) || 'usuário';
    const corpoTeste = testes.slice(0, 5).map((t) => nome(t.uid) + (t.tipo === 'revogado'
      ? ' voltou com o e-mail de uma conta revogada (nada foi alterado).'
      : ' repetiu o e-mail: o teste grátis segue a data antiga.')).join(' ');
    const resp = await msg.sendEachForMulticast({
      tokens,
      data: { title: 'Prontidão · teste grátis repetido', body: corpoTeste, icon: 'assets/icon-192.png', link: LINK }
    });
    console.log('Push admin (teste repetido) — sucesso:', resp.successCount, '· falha:', resp.failureCount);
  }

  const updates = {};
  if (novos.length) updates[CURSOR_REF] = agora;
  vencendo.forEach(([uid, u]) => { updates[VENC_MARCAS_REF + '/' + uid] = u.cob.prox; });
  if (Object.keys(updates).length) await db.ref().update(updates);

  process.exit(0);
})().catch((e) => {
  console.error('Erro:', e && e.message ? e.message : e);
  process.exit(1);
});
