/**
 * O que vai para a webview do chat: o HTML da página (com CSP e nonce) e as mensagens
 * prontas para a tela (markdown renderizado no host, nunca HTML vindo do agente).
 */
import * as vscode from 'vscode';
import { extractSpecialists, renderMarkdown } from '../markdown';
import { countApplicable } from '../vibing';
import type { StoredMessage, ViewMessage } from './types';

export function toView(m: StoredMessage): ViewMessage {
  if (m.role !== 'bot') return m;
  const { body, specialists } = extractSpecialists(m.text);
  const { html, codeBlocks } = renderMarkdown(body);
  const applicable = countApplicable(m.text, m.files?.filter((f) => f.saved) ?? []);
  return { ...m, html, specialists, codeBlocks, ...(applicable ? { applicable } : {}) };
}

export function chatHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = globalThis.crypto.randomUUID().replace(/-/g, '');
  const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', f));
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data: blob:`,
    `style-src ${webview.cspSource}`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('chat.css')}">
<title>Orquestrador</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${uri('chat.js')}"></script>
</body>
</html>`;
}
