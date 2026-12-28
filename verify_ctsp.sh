#!/bin/bash
# ============================================================
# verify_ctsp.sh v2 (adaptado Windows/Git Bash) — Verificação de início de sessão (Bombeiro CTSP)
# Suporta 2 layouts:
#   • v1.53+ : index.html (lógica) + data.js (TOPICOS/QI/FCI/RESUMOS_BANCO)
#   • legado : index.html único (dados embutidos)
# Uso: bash verify_ctsp.sh [dir_ou_index]
# ============================================================
set -u
ARG="${1:-.}"
if [ -d "$ARG" ]; then DIR="$ARG"; else DIR="$(dirname "$ARG")"; fi
REPO_ABS="$(cd "$DIR" && pwd)"
W_ABS="$REPO_ABS/.tmp/verify_ctsp"
W="$DIR/.tmp/verify_ctsp"
mkdir -p "$W"; cp "$DIR/index.html" "$W/index.html"
DATA=""
[ -f "$DIR/data.js" ] && { cp "$DIR/data.js" "$W/data.js"; DATA="data.js"; }
cd "$W"

echo "=== ARQUIVOS ==="
echo "index.html: bytes=$(wc -c < index.html) linhas=$(wc -l < index.html)"
if [ -n "$DATA" ]; then
echo "data.js: bytes=$(wc -c < data.js) linhas=$(wc -l < data.js) [layout 2 arquivos]"
else
echo "data.js: AUSENTE [layout legado, dados embutidos no index]"
fi

echo "=== SEGURANCA no index.html (esperado: unsafe-eval=0, initializeApp=1, checkRateLimit=2, isAdmin>=7, sanitize>=17) ==="
for t in unsafe-eval isAdmin sanitize initializeApp checkRateLimit; do
echo "$t=$(grep -o "$t" index.html | wc -l)"
done
if [ -n "$DATA" ]; then
echo "-- data.js deve ser SO dados: unsafe-eval=$(grep -o 'unsafe-eval' data.js | wc -l) initializeApp=$(grep -o 'initializeApp' data.js | wc -l) (esperado 0/0)"
fi

echo "=== PROIBIDOS em ambos os arquivos (esperado 0) ==="
for t in "Parte 3.1" "Parte 7.2" "57390"; do
N=$(cat index.html ${DATA} | grep -o "$t" | wc -l)
echo "\"$t\"=$N"
done
echo "Cap.4_total=$(cat index.html ${DATA} | grep -o 'Cap\.4' | wc -l) (legitimo se todas as ocorrencias citarem MABOM)"

echo "-- leitura/escrita direta de questoes/flashcards no RTDB (PJ24: auto-heal removido; esperado 0)"
echo "db_ref_questoes_flashcards=$(grep -o "db\.ref('\(questoes\|flashcards\)'" index.html | wc -l)"
echo "screen_animacao_both=$(grep -c 'screenIn .2s var(--ease-out) both' index.html) (esperado 0, b263: both gruda transform e quebra fixed/sticky)"

echo "-- onclick com campo de texto livre interpolado (esperado 0 -- S4, PLANO_correcao_seguranca.md)"
echo "onclick_texto_livre=$(grep -c "onclick=\"[^\"]*\${[^}]*\(nome\|email\|texto\|descricao\|titulo\|corpo\)" index.html || true)"

echo "=== SINTAXE ==="
python -c "
import re
html = open('index.html', encoding='utf-8').read()
s = re.findall(r'<script(?![^>]*src)[^>]*>(.*?)</script>', html, re.DOTALL)
open('main.js','w',encoding='utf-8').write(max(s, key=len))
"
node --check main.js && echo "index_script=OK" || echo "index_script=FALHOU"
if [ -n "$DATA" ]; then
node --check data.js && echo "data_js=OK" || echo "data_js=FALHOU"
# PS1 (b220): data.js saiu do repo publico e NAO e mais servido por <script src>.
# A tag de volta significa conteudo exposto de novo. Esperado agora: AUSENTE.
grep -q '<script[^>]*src="data.js' index.html && echo "tag_data_js=FALHOU (voltou o <script src=data.js> -- conteudo exposto no repo publico)" || echo "tag_data_js=AUSENTE_OK (correto pos-PS1)"
# Substitui o antigo check "combinado" (PJ25, b224). Concatenar data.js + o script do
# index.html simulava o layout pre-PS1 e sempre falhava por dupla declaracao de TOPICOS.
# O contrato que importa hoje e outro: TODO bloco de topo do data.js tem de chegar ao
# app por _popularGlobaisConteudo(). Foi essa classe que quebrou o SUBTOPICOS no b221.
cat > _globais.js <<'EOF'
const fs=require('fs');
const data=fs.readFileSync('data.js','utf-8');
const html=fs.readFileSync('index.html','utf-8');
const NL=String.fromCharCode(10);
const declarados=data.split(NL).map(l=>{const m=/^(?:const|let|var) +([A-Z][A-Z0-9_]*) *=/.exec(l);return m?m[1]:null;}).filter(Boolean);
const ini=html.indexOf('function _popularGlobaisConteudo(');
const populados=new Set();
if(ini>=0){
  const corpo=html.slice(ini,html.indexOf(NL+'}',ini));
  const util=corpo.split(NL).filter(l=>l.trim().indexOf('//')!==0).join(NL);
  [...util.matchAll(/([A-Z][A-Z0-9_]*) *=[^=]/g)].forEach(m=>populados.add(m[1]));
}
if(ini<0||!populados.size){console.log('globais_orfaos=INDETERMINADO (nao li _popularGlobaisConteudo no index.html)');process.exit(0);}
const orfaos=declarados.filter(n=>!populados.has(n));
console.log('blocos_em_data_js='+declarados.length+' populados_no_app='+populados.size);
console.log('globais_orfaos='+orfaos.length+(orfaos.length?' ('+orfaos.join(',')+' -- declarados no data.js e NUNCA entregues ao app)':''));
EOF
node _globais.js
fi

echo "=== TOKENS CSS (esperado: tokens_fantasma=0) ==="
cat > _tokens.js <<'EOF'
const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf-8');
const declared = new Set();
const declRe = /--([a-zA-Z][a-zA-Z0-9-]*)\s*:/g;
let m;
while ((m = declRe.exec(html))) declared.add(m[1]);
const used = new Set();
const useRe = /var\(\s*--([a-zA-Z][a-zA-Z0-9-]*)\s*(?:,|\))/g;
while ((m = useRe.exec(html))) used.add(m[1]);
const fantasma = [...used].filter(t => !declared.has(t)).sort();
console.log('tokens_fantasma=' + fantasma.length + (fantasma.length ? ' (' + fantasma.map(t => '--' + t).join(',') + ')' : ''));
EOF
node _tokens.js

echo "=== CONTEUDO ==="
if [ -n "$DATA" ]; then SRC=data.js; else SRC=main.js; fi
cat > _count.js <<EOF
const fs = require('fs');
const src = fs.readFileSync('$SRC', 'utf-8');
EOF
cat >> _count.js <<'EOF'
function extractBalanced(name, open, close) {
  const re = new RegExp('(?:const|let|var)\\s+' + name + '\\s*=\\s*');
  const m = src.match(re);
  if (!m) return null;
  let i = m.index + m[0].length;
  while (src[i] !== open) i++;
  let depth = 0, start = i, inStr = null, esc = false;
  for (; i < src.length; i++) {
    const c = src[i];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (inStr) { if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return null;
}
const QI  = eval('(' + extractBalanced('QI', '{', '}') + ')');
const FCI = eval('(' + extractBalanced('FCI', '[', ']') + ')');
const RES = eval('(' + extractBalanced('RESUMOS_BANCO', '[', ']') + ')');
const TOPsrc = extractBalanced('TOPICOS', '{', '}');
const TOP = TOPsrc ? eval('(' + TOPsrc + ')') : {};
const INCsrc = extractBalanced('INCIDENCIA', '[', ']');
const INC = INCsrc ? eval('(' + INCsrc + ')') : [];
let totalQ = 0, ids = new Set(), semTopico = [];
for (const [area, qs] of Object.entries(QI)) {
  totalQ += qs.length;
  for (const q of qs) { ids.add(q.id); if (!q.topico) semTopico.push(q.id); }
}
console.log('questoes_total=' + totalQ);
console.log('ids_unicos=' + ids.size);
console.log('duplicatas=' + (totalQ - ids.size));
console.log('sem_topico=' + (semTopico.length ? semTopico.join(',') : '0'));
console.log('flashcards=' + FCI.length);
console.log('resumos=' + RES.length);
console.log('por_area=' + Object.entries(QI).map(([k, v]) => k + ':' + v.length).join(' '));

// ── Integridade da chave de resposta (auditoria jul/26, item 3) ──
// verify não pegava: nº de opções, range do gabarito, topico inválido, ids fantasma
// no INCIDENCIA. Uma questão sem ops/g quebraria renderQuizQ/renderSimQ sem guard.
let opsRuim = [], gRuim = [], topInvalido = [];
for (const qs of Object.values(QI)) {
  for (const q of qs) {
    if (!Array.isArray(q.ops) || q.ops.length !== 5)
      opsRuim.push(q.id + '(' + (Array.isArray(q.ops) ? q.ops.length : 'sem ops') + ')');
    if (!Number.isInteger(q.g) || q.g < 0 || (Array.isArray(q.ops) && q.g >= q.ops.length))
      gRuim.push(q.id + '(g=' + q.g + ')');
    if (q.topico && !(q.topico in TOP)) topInvalido.push(q.id + '->' + q.topico);
  }
}
let incFantasma = [];
for (const item of INC)
  for (const qid of (item.qs || []))
    if (!ids.has(qid)) incFantasma.push((item.assunto || '?') + '->' + qid);
console.log('ops_diferente_de_5=' + (opsRuim.length ? opsRuim.join(',') : '0'));
console.log('gabarito_fora_do_range=' + (gRuim.length ? gRuim.join(',') : '0'));
console.log('topico_invalido=' + (topInvalido.length ? topInvalido.join(',') : '0'));
console.log('incidencia_ids_fantasma=' + (incFantasma.length ? incFantasma.join(',') : '0'));
EOF
node _count.js
echo "=== HARNESSES (laco sobre testes/harness_*.js + teste_* explicitos; materiais/ e gitignorado: SKIP se a pasta nao existir; esperado falhas=0) ==="
HDIR="$REPO_ABS/materiais/entregas/testes"
# Excecoes: NAO rodam no laco. Cada uma com motivo; sair daqui e consertar/apagar o arquivo.
EXCECOES="
harness_b13_cirurgico_novasPorCobertura|lento e instavel: estoura o heap do Node (OOM aos ~125s, e >30 min com 4 GB); medicao de cobertura, nao regressao; rodar a mao com --max-old-space-size ou reduzir as 200 chamadas/limite
"
# Timeout por harness (segundos); padrao 120. Os b13_* sao simulacoes pesadas.
timeout_de() { case "$1" in harness_b13_*) echo 300;; *) echo 120;; esac; }
H_FALHAS=0; H_RODADOS=0; H_EXC=0
# Em paralelo (b320): os harnesses so leem o repo, cada um no seu processo Node. Teto de 4 por causa da
# memoria (PC de 8 GB); VERIFY_JOBS=1 volta ao modo em serie. Os b13_* (mais longos) saem na frente.
roda_harness() {
  local h; h="$(basename "$1" .js)"
  timeout "$(timeout_de "$h")" node "$1" > "$W_ABS/_h_$h.log" 2>&1; echo $? > "$W_ABS/_rc_$h"
}
export -f roda_harness timeout_de; export W_ABS
if [ -d "$HDIR" ]; then
  rm -f "$W_ABS"/_rc_*
  for f in "$HDIR"/harness_b13_*.js "$HDIR"/harness_*.js "$HDIR"/teste_mascote_motor.js "$HDIR"/teste_p3b_mascote_reacoes.js "$HDIR"/teste_b4_mascote_cards.js; do
    [ -f "$f" ] && ! echo "$EXCECOES" | grep -q "^$(basename "$f" .js)|" && printf '%s\0' "$f"
  done | awk 'BEGIN{RS=ORS="\0"} !v[$0]++' | xargs -0 -P "${VERIFY_JOBS:-4}" -I{} bash -c 'roda_harness "$1"' _ {}
  for f in "$HDIR"/harness_*.js "$HDIR"/teste_mascote_motor.js "$HDIR"/teste_p3b_mascote_reacoes.js "$HDIR"/teste_b4_mascote_cards.js; do
    h="$(basename "$f" .js)"
    [ -f "$f" ] || { echo "$h=SKIP (arquivo ausente)"; continue; }
    motivo="$(echo "$EXCECOES" | grep "^$h|" | cut -d'|' -f2)"
    if [ -n "$motivo" ]; then echo "$h=EXCECAO ($motivo)"; H_EXC=$((H_EXC+1)); continue; fi
    H_RODADOS=$((H_RODADOS+1))
    rc="$(cat "$W_ABS/_rc_$h" 2>/dev/null)"; rc="${rc:-99}" # sem codigo gravado = nao rodou = falha
    if [ $rc -eq 0 ]; then echo "$h=OK"; else echo "$h=FALHOU$([ $rc -eq 124 ] && echo ' [TIMEOUT]') (ver $W_ABS/_h_$h.log)"; H_FALHAS=$((H_FALHAS+1)); fi
  done
else
  echo "harnesses=SKIP (materiais/entregas/testes ausente neste checkout)"
fi
echo "harnesses_rodados=$H_RODADOS harnesses_falhas=$H_FALHAS harnesses_excecoes=$H_EXC"
echo "-- onclick com sanitize( dentro do atributo (esperado 0; b266 SEG-13)"
echo "onclick_sanitize=$(grep -c 'onclick="[^"]*sanitize(' index.html || true)"
echo "-- b273: aluno novo consegue se cadastrar e confirmar o e-mail (conta descartavel, apagada no fim; esperado OK)"
if [ -n "$FIREBASE_SERVICE_ACCOUNT_PATH" ] && [ -d "$REPO_ABS/.github/scripts/node_modules" ]; then
  if node "$REPO_ABS/.github/scripts/conferir-cadastro.js" > "$W_ABS/conferir_cadastro.log" 2>&1; then echo "conferir_cadastro=OK"
  else echo "conferir_cadastro=FALHOU"; grep "FALHA" "$W_ABS/conferir_cadastro.log"; fi
else echo "conferir_cadastro=SKIP (sem credencial local)"; fi
echo "=== FIM - comparar com o ultimo historico ==="