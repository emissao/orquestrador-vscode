/** Utilitários pequenos compartilhados pelo host. */
import { redactSecrets } from './profile';

/** Id aleatório (mensagens, grupos). */
export const newId = (): string => globalThis.crypto.randomUUID();

/** Mensagem de erro para tela/log, sem nada que pareça chave. */
export function errMsg(e: unknown): string {
  return redactSecrets(e instanceof Error ? e.message : String(e));
}
