export interface ExecuteApiRequest {
  code: string;
  language: string;
  stdin?: string;
  expectedOutput?: string;
}

export interface ExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  outputExceeded: boolean;
  durationMs: number;
  expectedOutput: string | null;
  outputMatched: boolean | null;
}
