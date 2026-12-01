/** Domain diagnostic and error sink port, keeping domain logic free of host globals and console I/O. */
export interface DomainDiagnosticSink {
  record(kind: string, details: unknown, withState?: boolean): void;
  reportError?(context: unknown, error?: unknown): void;
}

let sink: DomainDiagnosticSink | undefined;

export function setDomainDiagnosticSink(next: DomainDiagnosticSink | undefined): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

export function emitDomainDiagnostic(kind: string, details: unknown, withState?: boolean): void {
  // Unit tests still inject `globalThis.storyDiagnostics` directly when no host sink is registered.
  const target = sink ?? (globalThis as { storyDiagnostics?: DomainDiagnosticSink }).storyDiagnostics;
  target?.record(kind, details, withState);
}

export function reportDomainError(context: unknown, error?: unknown): void {
  sink?.reportError?.(context, error);
}
