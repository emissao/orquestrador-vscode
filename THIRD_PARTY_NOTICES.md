# Avisos de terceiros

O Orquestrador inclui código de projetos open source. Os arquivos copiados mantêm o cabeçalho com a origem e a licença.

## Continue

- Projeto: Continue — https://github.com/continuedev/continue
- Licença: Apache License 2.0 (cópia em `src/vendor/continue/LICENSE`)
- Copyright (c) Continue Dev, Inc.
- Commit usado: `5522c6f44ca0ac3528b37244818fbfa39b5af470`
- Arquivos copiados (em `src/vendor/continue/`):
  | Nosso arquivo | Original | Mudanças |
  |---|---|---|
  | `AutocompleteDebouncer.ts` | `core/autocomplete/util/AutocompleteDebouncer.ts` | `uuid` trocado por `crypto.randomUUID` |
  | `postprocessing.ts` | `core/autocomplete/postprocessing/index.ts` + `lineIsRepeated` de `core/autocomplete/filtering/streamTransforms/lineStream.ts` | `ILLM` vira `{ model }`; Levenshtein local no lugar de `fastest-levenshtein` |
  | `lcs.ts` | `core/util/lcs.ts` | nenhuma |
- Adaptação: `src/features/autocomplete.ts` (provedor de autocompletar do VS Code ligado aos provedores do Orquestrador), inspirado em `extensions/vscode/src/autocomplete/completionProvider.ts`.

## Cline (referência de design)

- Projeto: Cline — https://github.com/cline/cline — Apache License 2.0.
- Nenhum arquivo copiado. A aplicação de código com diff e aprovação (botão **Vibing**, `src/vibing.ts` e `src/applyPlan.ts`) foi escrita no Orquestrador seguindo a mesma ideia (editar arquivo → mostrar diff → o usuário aprova).
