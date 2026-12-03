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
  const target = sink ?? (globalThis as { storyDiagnostics?: DomainDiagnosticSink }).storyDiagnostics;
  target?.record(kind, details, withState);
}

export function reportDomainError(context: unknown, error?: unknown): void {
  sink?.reportError?.(context, error);
}
