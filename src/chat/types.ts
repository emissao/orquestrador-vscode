/**
 * Tipos do chat: o que fica no histórico (StoredMessage), o que vai para a tela (ViewMessage)
 * e o que circula entre as etapas de uma execução.
 */
import type { DirectLineAttachment } from '../directline';
import type { CodeBlock } from '../markdown';
import type { Usage } from '../providers/types';

export type Role = 'user' | 'bot' | 'notice' | 'error' | 'group';
export type GroupMode = 'single' | 'parallel' | 'chain' | 'flow';

export interface GroupStage {
  agents: GroupAgent[];
  prompt?: string;
}

export interface GroupAgent {
  id: string;
  name: string;
  color: number;
  kind: string;
}

export interface StoredMessage {
  id: string;
  role: Role;
  text: string;
  time: number;
  // user
  attachments?: string[];
  contexts?: string[];
  // group
  mode?: GroupMode;
  stages?: GroupStage[];
  flowName?: string;
  // bot / error / notice dentro de um grupo
  groupId?: string;
  agentId?: string;
  /** Etapa dentro do grupo (o mesmo agente pode aparecer em mais de uma). */
  stage?: number;
  agentName?: string;
  color?: number;
  elapsedMs?: number;
  partial?: boolean;
  errorTitle?: string;
  retry?: boolean;
  /** bot: arquivos enviados pelo agente (o conteúdo fica em disco, ver filesDir). */
  files?: StoredFile[];
  /** bot: quem respondeu (provedor · modelo) e uso de tokens, quando a API informa. */
  via?: string;
  usage?: Usage;
  /** Consultas ao projeto feitas pelo agente (resumos, sem conteúdo). */
  tools?: string[];
  /** Passos mostrados enquanto o agente trabalhava (sem conteúdo nem chaves). */
  steps?: string[];
}

export interface StoredFile {
  name: string;
  mime: string;
  size?: number;
  /** Conteúdo gravado em filesDir(mensagem)/name. */
  saved: boolean;
  url?: string;
  error?: string;
}

/** Resultado de um agente, para a próxima etapa. */
export interface AgentOutput {
  text: string;
  files: DirectLineAttachment[];
  /** Metadados para o log de fluxo (sem conteúdo). */
  meta?: { elapsedMs: number; model?: string; via?: string; fallback: boolean; usage?: Usage };
}

export interface IncomingAttachment {
  name: string;
  mime: string;
  data: string; // base64
}

export interface EditorContext {
  label: string;
  fileName: string;
  language: string;
  text: string;
}

export interface RunInput {
  text: string;
  files: DirectLineAttachment[];
  /** Os arquivos vieram da resposta de outra etapa (não do usuário). */
  forwarded?: boolean;
}

/** Mensagem pronta para a tela (bot: markdown já renderizado no host). */
export interface ViewMessage extends StoredMessage {
  html?: string;
  specialists?: string[];
  codeBlocks?: CodeBlock[];
  /** Arquivos que o botão "Vibing" aplicaria (0 = sem botão). */
  applicable?: number;
}
