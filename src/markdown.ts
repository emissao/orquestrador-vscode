/**
 * Markdown -> HTML seguro (markdown-it com html:false) + highlight.js.
 * Sem dependência do vscode: roda no extension host e nos testes.
 */
import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import shell from 'highlight.js/lib/languages/shell';
import powershell from 'highlight.js/lib/languages/powershell';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import python from 'highlight.js/lib/languages/python';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import csharp from 'highlight.js/lib/languages/csharp';
import sql from 'highlight.js/lib/languages/sql';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import ini from 'highlight.js/lib/languages/ini';
import markdown from 'highlight.js/lib/languages/markdown';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import diff from 'highlight.js/lib/languages/diff';
import plaintext from 'highlight.js/lib/languages/plaintext';
import type { HLJSApi, Language } from 'highlight.js';

/** Gramática mínima de HCL/Terraform (highlight.js não traz uma). */
function hcl(h: HLJSApi): Language {
  return {
    name: 'HCL',
    aliases: ['terraform', 'tf', 'tfvars', 'hcl2'],
    keywords: {
      keyword:
        'resource data variable output locals module provider terraform backend required_providers dynamic content for in if for_each count depends_on lifecycle moved import check',
      literal: 'true false null',
    },
    contains: [
      h.HASH_COMMENT_MODE,
      h.C_LINE_COMMENT_MODE,
      h.C_BLOCK_COMMENT_MODE,
      {
        className: 'string',
        begin: '"',
        end: '"',
        contains: [h.BACKSLASH_ESCAPE, { className: 'subst', begin: /\$\{/, end: /\}/ }],
      },
      { className: 'string', begin: /<<-?\s*[A-Z_]+\s*$/m, end: /^\s*[A-Z_]+\s*$/m },
      h.NUMBER_MODE,
      { className: 'attr', begin: /\b[A-Za-z_][\w-]*(?=\s*=(?!=))/ },
      { className: 'title.function', begin: /\b[a-z_]\w*(?=\()/ },
    ],
  };
}

const langs: Record<string, (h: HLJSApi) => Language> = {
  bash, shell, powershell, json, yaml, python, javascript, typescript, csharp, sql, xml, css,
  dockerfile, ini, markdown, go, java, diff, plaintext, hcl,
};
for (const [name, def] of Object.entries(langs)) hljs.registerLanguage(name, def);
hljs.registerAliases(['ps', 'ps1', 'pwsh'], { languageName: 'powershell' });
hljs.registerAliases(['sh', 'zsh', 'azcli', 'az'], { languageName: 'bash' });
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['cs'], { languageName: 'csharp' });
hljs.registerAliases(['kusto', 'kql', 'txt', 'text'], { languageName: 'plaintext' });

/** info string do markdown -> languageId do VS Code (para "Inserir no editor"). */
const VSCODE_LANG: Record<string, string> = {
  hcl: 'terraform', tf: 'terraform', terraform: 'terraform', tfvars: 'terraform',
  sh: 'shellscript', bash: 'shellscript', shell: 'shellscript', zsh: 'shellscript', azcli: 'shellscript', az: 'shellscript',
  ps: 'powershell', ps1: 'powershell', pwsh: 'powershell', powershell: 'powershell',
  js: 'javascript', javascript: 'javascript', ts: 'typescript', typescript: 'typescript',
  py: 'python', python: 'python', yml: 'yaml', yaml: 'yaml', json: 'json',
  cs: 'csharp', csharp: 'csharp', sql: 'sql', xml: 'xml', html: 'html', css: 'css',
  dockerfile: 'dockerfile', ini: 'ini', md: 'markdown', markdown: 'markdown', go: 'go', java: 'java',
  diff: 'diff', bicep: 'bicep', kql: 'kusto', kusto: 'kusto',
};

const SHELL_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'powershell', 'ps', 'ps1', 'pwsh', 'cmd', 'bat', 'azcli', 'az', 'console', 'terminal']);
export const isShellLang = (lang: string) => SHELL_LANGS.has(lang.toLowerCase());

export function vscodeLanguageId(lang: string): string {
  return VSCODE_LANG[lang.toLowerCase()] ?? (lang ? lang.toLowerCase() : 'plaintext');
}

export interface CodeBlock {
  lang: string;
  code: string;
}

export interface RenderedMarkdown {
  html: string;
  codeBlocks: CodeBlock[];
}

interface RenderEnv {
  codeBlocks: CodeBlock[];
}

const md: MarkdownIt = new MarkdownIt({ html: false, linkify: true, typographer: false, breaks: false });

md.renderer.rules.fence = (tokens, idx, _opts, env: RenderEnv) => {
  const token = tokens[idx];
  const lang = (token.info || '').trim().split(/\s+/)[0] ?? '';
  const code = token.content.replace(/\n$/, '');
  const i = env.codeBlocks.length;
  env.codeBlocks.push({ lang, code });

  let highlighted: string;
  const known = lang && hljs.getLanguage(lang);
  try {
    highlighted = known ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value : md.utils.escapeHtml(code);
  } catch {
    highlighted = md.utils.escapeHtml(code);
  }
  const label = md.utils.escapeHtml(lang || 'texto');
  return (
    `<div class="code-block" data-code-index="${i}">` +
    `<div class="code-head"><span class="code-lang">${label}</span><span class="code-actions">` +
    (isShellLang(lang) ? `<button class="code-btn" data-action="terminal-code" title="Digitar/executar no terminal (pede confirmação)">Terminal</button>` : '') +
    `<button class="code-btn" data-action="type-code" title="A extensão digita no editor (pede confirmação)">Digitar</button>` +
    `<button class="code-btn" data-action="copy-code" title="Copiar bloco">Copiar</button>` +
    `</span></div>` +
    `<pre><code class="hljs${known ? ` language-${label}` : ''}">${highlighted}</code></pre></div>\n`
  );
};

md.renderer.rules.code_block = (tokens, idx, opts, env: RenderEnv, self) => {
  // Bloco indentado: tratado como fence sem linguagem.
  const t = tokens[idx];
  t.info = '';
  return md.renderer.rules.fence!(tokens, idx, opts, env, self);
};

md.renderer.rules.table_open = () => '<div class="table-wrap"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

// Imagens remotas seriam bloqueadas pela CSP: mostramos como link.
md.renderer.rules.image = (tokens, idx) => {
  const t = tokens[idx];
  const src = md.utils.escapeHtml(t.attrGet('src') ?? '');
  const alt = md.utils.escapeHtml(t.content || 'imagem');
  return `<a href="${src}" class="img-link">🖼 ${alt}</a>`;
};

export function renderMarkdown(text: string): RenderedMarkdown {
  const env: RenderEnv = { codeBlocks: [] };
  const html = md.render(text, env);
  return { html, codeBlocks: env.codeBlocks };
}

const SPECIALISTS_RE = /^\s*(?:[>\-•]\s*)?especialistas?(?:\s+consultados?|\s+acionados?)?\s*:\s*(.+?)\s*$/i;

/**
 * Procura a linha "Especialistas: X, Y" (com ou sem **), remove do corpo e devolve os nomes.
 * Linhas dentro de blocos de código são ignoradas.
 */
export function extractSpecialists(text: string): { body: string; specialists: string[] } {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = line.replace(/[*`]/g, '').match(SPECIALISTS_RE);
    if (!m) continue;
    const specialists = m[1]
      .split(/\s*(?:,|;|\||\s+e\s+|\s+and\s+)\s*/i)
      .map((s) => s.replace(/^[_\s]+|[_\s.]+$/g, '').trim())
      .filter(Boolean);
    if (!specialists.length) continue;
    lines.splice(i, 1);
    // Remove linha em branco/hr que sobrou isolada no começo ou no fim.
    const body = lines.join('\n').replace(/^\s*(?:-{3,}|\*{3,})?\s*\n/, '').replace(/\n\s*(?:-{3,}|\*{3,})\s*$/, '').trim();
    return { body, specialists };
  }
  return { body: text.trim(), specialists: [] };
}

/** Junta todos os blocos de código de um texto markdown (para "Copiar todo o código"). */
export function allCode(blocks: CodeBlock[]): string {
  return blocks.map((b) => b.code).join('\n\n');
}
