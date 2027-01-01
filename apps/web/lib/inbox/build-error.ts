/** A failure with a short code that is safe to store and show. No imports: pure readings throw it. */
export class BuildError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BuildError";
  }
}
