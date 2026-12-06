// Copiado de Continue (https://github.com/continuedev/continue), commit 5522c6f44ca0ac3528b37244818fbfa39b5af470,
// arquivo core/autocomplete/util/AutocompleteDebouncer.ts. Licença Apache-2.0 (ver LICENSE nesta pasta). Copyright (c) Continue Dev, Inc.
// Modificações: uuid trocado por crypto.randomUUID.

const uuidv4 = () => globalThis.crypto.randomUUID();

export class AutocompleteDebouncer {
  private debounceTimeout: NodeJS.Timeout | undefined = undefined;
  private currentRequestId: string | undefined = undefined;

  async delayAndShouldDebounce(debounceDelay: number): Promise<boolean> {
    // Generate a unique ID for this request
    const requestId = uuidv4();
    this.currentRequestId = requestId;

    // Clear any existing timeout
    if (this.debounceTimeout) {
      clearTimeout(this.debounceTimeout);
    }

    // Create a new promise that resolves after the debounce delay
    return new Promise<boolean>((resolve) => {
      this.debounceTimeout = setTimeout(() => {
        // When the timeout completes, check if this is still the most recent request
        const shouldDebounce = this.currentRequestId !== requestId;

        // If this is the most recent request, it shouldn't be debounced
        if (!shouldDebounce) {
          this.currentRequestId = undefined;
        }

        resolve(shouldDebounce);
      }, debounceDelay);
    });
  }
}
