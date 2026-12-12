import { NextResponse } from "next/server";
import type { ExecuteApiRequest, ExecutionResult } from "@/lib/execute-types";

export const runtime = "nodejs";
export const maxDuration = 15;

const SUPPORTED_LANGUAGES = new Set(["python", "javascript", "java", "cpp"]);

export async function POST(request: Request) {
  let body: ExecuteApiRequest;
  try {
    body = (await request.json()) as ExecuteApiRequest;
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const code = typeof body?.code === "string" ? body.code : "";
  const language = typeof body?.language === "string" ? body.language : "";
  const stdin = typeof body?.stdin === "string" ? body.stdin : "";
  const expectedOutput = typeof body?.expectedOutput === "string" ? body.expectedOutput : null;

  if (!code.trim()) return NextResponse.json({ success: false, error: "No code provided." }, { status: 400 });
  if (code.length > 12_000) return NextResponse.json({ success: false, error: "Code is too long (max 12,000 characters)." }, { status: 400 });
  if (stdin.length > 10_000) return NextResponse.json({ success: false, error: "Input is too long (max 10,000 characters)." }, { status: 400 });
  if (expectedOutput !== null && expectedOutput.length > 10_000) return NextResponse.json({ success: false, error: "Expected output is too long (max 10,000 characters)." }, { status: 400 });
  if (!SUPPORTED_LANGUAGES.has(language)) return NextResponse.json({ success: false, error: "Unsupported execution language. Supported: Python, JavaScript, Java, C++." }, { status: 400 });

  const executorUrl = process.env.EXECUTOR_URL?.trim();
  const executorToken = process.env.EXECUTOR_TOKEN?.trim();
  if (!executorUrl || !executorToken) {
    return NextResponse.json({ success: false, error: "Code execution service is not configured. Set EXECUTOR_URL and EXECUTOR_TOKEN on the server." }, { status: 503 });
  }

  try {
    const response = await fetch(`${executorUrl.replace(/\/$/, "")}/run`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${executorToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ code, language, stdin }),
      signal: AbortSignal.timeout(12_000),
      cache: "no-store",
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return NextResponse.json({ success: false, error: payload.error || "Execution service request failed." }, { status: response.status });
    }

    const output = String(payload.stdout ?? "");
    const normalise = (value: string) => value.replace(/\r\n/g, "\n").replace(/\n$/, "");
    const resultPasses = (value: Record<string, unknown>) => value.exitCode === 0 && !value.timedOut && !value.outputExceeded;
    const result: ExecutionResult = {
      stdout: output,
      stderr: String(payload.stderr ?? ""),
      exitCode: Number.isInteger(payload.exitCode) ? payload.exitCode : 1,
      timedOut: Boolean(payload.timedOut),
      outputExceeded: Boolean(payload.outputExceeded),
      durationMs: Number(payload.durationMs) || 0,
      expectedOutput,
      outputMatched: expectedOutput === null ? null : resultPasses(payload) && normalise(output) === normalise(expectedOutput),
    };

    return NextResponse.json({ success: true, result });
  } catch (error) {
    console.error("[/api/execute] executor error:", error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error && error.name === "TimeoutError"
        ? "Execution service request timed out."
        : "Could not reach isolated execution service.",
    }, { status: 502 });
  }
}
