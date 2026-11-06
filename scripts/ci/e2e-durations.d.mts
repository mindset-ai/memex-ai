export interface FileDuration {
  file: string;
  tests: number;
  attempts: number;
  ms: number;
}
export function fileDurations(report: unknown): FileDuration[];
export function durationsMarkdown(rows: FileDuration[], label: string): string;
