/**
 * Templates das etapas de fluxo. Cada execução é independente: as etapas passam contexto
 * só pelas variáveis abaixo (sem histórico escondido entre execuções).
 *
 *   {{input}}               pergunta do usuário (também {pergunta})
 *   {{previous.output}}     resposta(s) da etapa anterior (também {resposta})
 *   {{previous.agents}}     nomes dos agentes da etapa anterior (também {agente})
 *   {{steps.NOME.output}}   resposta(s) de uma etapa anterior pelo nome
 *   {{steps.NOME.agents}}   nomes dos agentes dessa etapa
 *
 * A troca é feita numa passada só: texto vindo de respostas nunca é reinterpretado como variável.
 */

export interface StepAgentOutput {
  name: string;
  text: string;
  files: string[];
}

export interface StepOutput {
  name: string;
  agents: StepAgentOutput[];
}

export interface TemplateContext {
  question: string;
  previous?: StepOutput;
  /** Etapas já concluídas, pelo nome. */
  steps: Map<string, StepOutput>;
}

const STEP_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const TOKEN = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}|\{(pergunta|agente|resposta)\}/g;

/** Nome padrão da etapa i (0-based). */
export const defaultStepName = (i: number) => `etapa${i + 1}`;

/** "Revisão de Segurança" -> "revisao-de-seguranca". */
export function slugStepName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export function isValidStepName(s: string): boolean {
  return STEP_NAME.test(s);
}

/**
 * Nomes finais das etapas: o informado vira slug; sem nome = etapaN (com sufixo se já usado).
 * Lança Error (mensagem para o usuário) se um nome informado for inválido ou repetido.
 */
export function stepNames(raw: Array<string | undefined>): string[] {
  const out: Array<string | undefined> = [];
  const used = new Set<string>();
  raw.forEach((r, i) => {
    const given = (r ?? '').trim();
    if (!given) return out.push(undefined);
    const slug = slugStepName(given);
    if (!isValidStepName(slug)) throw new Error(`Etapa ${i + 1}: nome inválido (use letras, números, - ou _).`);
    if (used.has(slug)) throw new Error(`Duas etapas com o nome "${slug}". Cada etapa precisa de um nome único.`);
    used.add(slug);
    out.push(slug);
  });
  return out.map((n, i) => {
    if (n) return n;
    let name = defaultStepName(i);
    for (let k = 2; used.has(name); k++) name = `${defaultStepName(i)}-${k}`;
    used.add(name);
    return name;
  });
}

function outputText(st: StepOutput | undefined): string {
  if (!st) return '';
  const one = (o: StepAgentOutput) => (o.files.length ? `${o.text}${o.text ? '\n\n' : ''}(Arquivos da resposta, anexados: ${o.files.join(', ')})` : o.text);
  if (st.agents.length === 1) return one(st.agents[0]);
  return st.agents.map((o) => `### ${o.name}\n${one(o)}`).join('\n\n');
}

export function renderTemplate(tpl: string, ctx: TemplateContext): string {
  return tpl.replace(TOKEN, (whole, path: string | undefined, legacy: string | undefined) => {
    if (legacy === 'pergunta') return ctx.question;
    if (legacy === 'resposta') return outputText(ctx.previous);
    if (legacy === 'agente') return (ctx.previous?.agents ?? []).map((a) => a.name).join(', ');
    const parts = (path ?? '').split('.');
    if (parts.length === 1 && parts[0] === 'input') return ctx.question;
    let st: StepOutput | undefined;
    let field: string | undefined;
    if (parts.length === 2 && parts[0] === 'previous') {
      st = ctx.previous;
      field = parts[1];
    } else if (parts.length === 3 && parts[0] === 'steps') {
      st = ctx.steps.get(parts[1]);
      field = parts[2];
      if (!st) return whole; // validado ao salvar; em tempo de execução, deixa visível
    } else return whole;
    if (field === 'output') return outputText(st);
    if (field === 'agents') return (st?.agents ?? []).map((a) => a.name).join(', ');
    return whole;
  });
}

/**
 * Valida as referências {{steps.X…}} e {{…}} desconhecidas de um fluxo.
 * Devolve a mensagem de erro (para o usuário) ou undefined.
 */
export function validateFlowTemplates(stages: Array<{ name: string; prompt?: string }>): string | undefined {
  const seen = new Set<string>();
  for (let i = 0; i < stages.length; i++) {
    const st = stages[i];
    for (const m of (st.prompt ?? '').matchAll(TOKEN)) {
      const path = m[1];
      if (!path) continue;
      const parts = path.split('.');
      const ok =
        (parts.length === 1 && parts[0] === 'input') ||
        (parts.length === 2 && parts[0] === 'previous' && ['output', 'agents'].includes(parts[1])) ||
        (parts.length === 3 && parts[0] === 'steps' && ['output', 'agents'].includes(parts[2]));
      if (!ok) return `Etapa ${i + 1}: variável desconhecida {{${path}}}. Use {{input}}, {{previous.output}} ou {{steps.NOME.output}}.`;
      if (parts[0] === 'steps' && !seen.has(parts[1])) {
        const later = stages.some((x) => x.name === parts[1]);
        return later
          ? `Etapa ${i + 1}: {{steps.${parts[1]}.output}} ainda não rodou nesse ponto (só etapas anteriores).`
          : `Etapa ${i + 1}: não existe etapa chamada "${parts[1]}".`;
      }
    }
    seen.add(st.name);
  }
  return undefined;
}
