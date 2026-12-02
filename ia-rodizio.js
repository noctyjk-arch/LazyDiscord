// src/ia-rodizio.js
// Rodízio de provedores de IA gratuitos. Usa só o fetch nativo do Node 18+, sem dependências.
// Tenta o primeiro provedor com chave; se ele estourar a cota, cair ou responder mal,
// passa para o próximo e deixa o que falhou em pausa.

const PROVEDORES = [
  {
    nome: 'groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    chave: process.env.GROQ_API_KEY,
    modelo: 'llama-3.3-70b-versatile', // confira o ID atual no console do Groq
    limiteDiario: 0, // teto de tokens por dia que VOCÊ aceita gastar (0 = sem teto)
  },
  {
    nome: 'gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    chave: process.env.GEMINI_API_KEY,
    modelo: 'gemini-3.5-flash-lite', // confira no AI Studio
    limiteDiario: 0,
  },
  {
    nome: 'openrouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    chave: process.env.OPENROUTER_API_KEY,
    modelo: 'openai/gpt-oss-120b:free', // use sempre modelos terminados em :free
    limiteDiario: 0,
  },
  {
    nome: 'mistral',
    url: 'https://api.mistral.ai/v1/chat/completions',
    chave: process.env.MISTRAL_API_KEY,
    modelo: 'mistral-small-latest',
    limiteDiario: 0,
  },
];

// Estado em memória (zera quando o servidor reinicia)
const estado = {};
for (const p of PROVEDORES) estado[p.nome] = { pausaAte: 0, dia: '', tokensHoje: 0 };

const hojeUTC = () => new Date().toISOString().slice(0, 10);

function fimDoDiaUTC() {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return d.getTime();
}

function pausar(p, status, corpo = '', retryAfter = 0) {
  let ms = 30_000; // rede, 5xx ou resposta ruim: 30 s
  if (status === 429) {
    // limite diário: espera até a meia-noite UTC; limite por minuto: espera o Retry-After
    ms = /day|daily/i.test(corpo) ? fimDoDiaUTC() - Date.now() : (retryAfter || 60) * 1000;
  } else if (status === 402 || status === 403) {
    ms = 60 * 60_000; // sem crédito ou bloqueado: 1 hora
  } else if (status === 401) {
    ms = Infinity; // chave inválida: desliga até reiniciar
  }
  estado[p.nome].pausaAte = Date.now() + ms;
}

function contarTokens(p, tokens) {
  const e = estado[p.nome];
  if (e.dia !== hojeUTC()) {
    e.dia = hojeUTC();
    e.tokensHoje = 0;
  }
  e.tokensHoje += tokens;
}

function estourouTeto(p) {
  const e = estado[p.nome];
  return p.limiteDiario > 0 && e.dia === hojeUTC() && e.tokensHoje >= p.limiteDiario;
}

async function perguntarIA(mensagens, maxTokens = 1000) {
  const falhas = [];

  for (const p of PROVEDORES) {
    if (!p.chave) continue; // sem chave: pula
    if (Date.now() < estado[p.nome].pausaAte) continue; // em pausa
    if (estourouTeto(p)) continue; // teto diário seu estourou

    try {
      const res = await fetch(p.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.chave}` },
        body: JSON.stringify({ model: p.modelo, messages: mensagens, max_tokens: maxTokens }),
        signal: AbortSignal.timeout(30_000),
      });

      if (!res.ok) {
        const corpo = await res.text();
        pausar(p, res.status, corpo, Number(res.headers.get('retry-after')));
        falhas.push(`${p.nome} (HTTP ${res.status})`);
        continue;
      }

      const dados = await res.json();
      const texto = dados.choices?.[0]?.message?.content?.trim();
      if (!texto) {
        pausar(p, 500);
        falhas.push(`${p.nome} (resposta vazia)`);
        continue;
      }

      contarTokens(p, dados.usage?.total_tokens ?? 0);
      return { texto, provedor: p.nome, modelo: p.modelo };
    } catch (err) {
      pausar(p, 500);
      const motivo = err.name === 'TimeoutError' ? 'tempo esgotado' : err.message;
      falhas.push(`${p.nome} (${motivo})`);
    }
  }

  const detalhe = falhas.length ? falhas.join('; ') : 'nenhuma chave configurada';
  throw new Error(`Nenhum provedor disponível: ${detalhe}`);
}

function estadoProvedores() {
  return PROVEDORES.map((p) => ({
    nome: p.nome,
    configurado: Boolean(p.chave),
    pausado: Date.now() < estado[p.nome].pausaAte,
    tokensHoje: estado[p.nome].dia === hojeUTC() ? estado[p.nome].tokensHoje : 0,
  }));
}

module.exports = { perguntarIA, estadoProvedores, PROVEDORES };
