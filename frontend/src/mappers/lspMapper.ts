import type * as Monaco from 'monaco-editor';

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspDiagnostic {
  range?: Partial<LspRange>;
  message?: string;
  severity?: number;
  source?: string;
  code?: string | number;
}

export function mapLspDiagnosticsToMonacoMarkers(
  diagnostics: LspDiagnostic[],
  monacoInstance: typeof Monaco
): Monaco.editor.IMarkerData[] {
  return (diagnostics ?? []).map((d) => ({
    startLineNumber: (d.range?.start?.line ?? 0) + 1,
    startColumn:     (d.range?.start?.character ?? 0) + 1,
    endLineNumber:   (d.range?.end?.line ?? 0) + 1,
    endColumn:       (d.range?.end?.character ?? 0) + 1,
    message:         d.message ?? '',
    severity: ({
      1: monacoInstance.MarkerSeverity.Error,
      2: monacoInstance.MarkerSeverity.Warning,
      3: monacoInstance.MarkerSeverity.Info,
      4: monacoInstance.MarkerSeverity.Hint,
    } as Record<number, Monaco.MarkerSeverity>)[d.severity ?? 1] ?? monacoInstance.MarkerSeverity.Error,
    source: d.source ?? 'lsp',
    code: d.code != null ? String(d.code) : undefined,
  }));
}
