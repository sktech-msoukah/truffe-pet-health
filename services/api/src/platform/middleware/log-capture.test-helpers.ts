// Captures Powertools log lines (INFO/DEBUG on stdout, WARN/ERROR on stderr) in call order.
import { vi, type MockInstance } from 'vitest';

export interface LogCapture {
  restore: () => void;
  raw: () => string;
  lines: () => Record<string, unknown>[];
}

export const captureLogs = (): LogCapture => {
  const chunks: string[] = [];
  const collect = (chunk: unknown): boolean => {
    chunks.push(String(chunk));
    return true;
  };
  const spies: MockInstance[] = [
    vi.spyOn(process.stdout, 'write').mockImplementation(collect),
    vi.spyOn(process.stderr, 'write').mockImplementation(collect),
  ];
  return {
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
    raw: () => chunks.join(''),
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
};
