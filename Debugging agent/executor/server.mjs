import http from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";

const PORT = Number(process.env.PORT || 8080);
const TOKEN = process.env.EXECUTOR_TOKEN;
const MAX_CODE = 12_000;
const MAX_INPUT = 10_000;
const MAX_OUTPUT = 16_384;
const TIMEOUT_MS = 10_000;
const MAX_CONCURRENT_RUNS = 2;
let activeRuns = 0;

const RUNTIMES = {
  python: {
    image: "python:3.12-alpine",
    file: "main.py",
    command: "printf '%s' \"$SOURCE_B64\" | base64 -d > /tmp/main.py && python /tmp/main.py",
  },
  javascript: {
    image: "node:22-alpine",
    file: "main.js",
    command: "printf '%s' \"$SOURCE_B64\" | base64 -d > /tmp/main.js && node /tmp/main.js",
  },
  java: {
    image: "eclipse-temurin:21-jdk-alpine",
    file: "Main.java",
    command: "printf '%s' \"$SOURCE_B64\" | base64 -d > /tmp/Main.java && cd /tmp && javac Main.java && java Main",
  },
  cpp: {
    image: "gcc:14",
    file: "main.cpp",
    command: "printf '%s' \"$SOURCE_B64\" | base64 -d > /tmp/main.cpp && g++ -std=c++20 -O0 -pipe /tmp/main.cpp -o /tmp/program && /tmp/program",
  },
};

function send(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(payload));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 30_000) {
        reject(new Error("Request body too large."));
        req.destroy();
      }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(body)); } catch { reject(new Error("Invalid JSON body.")); }
    });
    req.on("error", reject);
  });
}

function runInContainer({ code, language, stdin }) {
  const runtime = RUNTIMES[language];
  const source = Buffer.from(code, "utf8").toString("base64");
  const cidPath = `/tmp/aura-${randomUUID()}.cid`;
  const args = [
    "run", "--rm", "-i", "--pull=never", "--cidfile", cidPath,
    "--network=none", "--ipc=none",
    "--memory=128m", "--memory-swap=128m", "--cpus=0.5",
    "--pids-limit=64", "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,size=32m",
    "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--user=65534:65534", "--stop-timeout=1",
    "--ulimit", "cpu=8:8",
    "--ulimit", "fsize=1048576:1048576",
    "--env", `SOURCE_B64=${source}`,
    runtime.image, "sh", "-lc", runtime.command,
  ];

  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let outputExceeded = false;
    let timedOut = false;
    let spawnError = null;
    let stopRequested = false;

    const stopContainer = async () => {
      if (stopRequested) return;
      stopRequested = true;
      try {
        const id = (await readFile(cidPath, "utf8")).trim();
        if (id) {
          const killer = spawn("docker", ["kill", id], { stdio: "ignore" });
          await new Promise(resolveKill => killer.on("close", resolveKill));
        }
      } catch {
        // Container may not have started or may already have exited.
      } finally {
        child.kill("SIGKILL");
      }
    };

    const collect = (target, chunk) => {
      const remaining = MAX_OUTPUT - Buffer.byteLength(stdout) - Buffer.byteLength(stderr);
      if (chunk.length > remaining) {
        outputExceeded = true;
        void stopContainer();
        return target;
      }
      return target + chunk.toString("utf8");
    };

    child.stdout.on("data", chunk => { stdout = collect(stdout, chunk); });
    child.stderr.on("data", chunk => { stderr = collect(stderr, chunk); });
    child.on("error", error => { spawnError = error; });
    child.on("close", exitCode => {
      clearTimeout(timer);
      void unlink(cidPath).catch(() => undefined);
      resolve({
        stdout,
        stderr: spawnError ? `Execution service error: ${spawnError.message}` : stderr,
        exitCode: typeof exitCode === "number" ? exitCode : 1,
        timedOut,
        outputExceeded,
        durationMs: Date.now() - started,
      });
    });

    child.stdin.end(stdin);
    const timer = setTimeout(() => {
      timedOut = true;
      void stopContainer();
    }, TIMEOUT_MS);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true });
  if (req.method !== "POST" || req.url !== "/run") return send(res, 404, { error: "Not found." });
  if (!TOKEN || req.headers.authorization !== `Bearer ${TOKEN}`) {
    return send(res, 401, { error: "Unauthorized." });
  }

  try {
    const body = await readJson(req);
    const code = typeof body.code === "string" ? body.code : "";
    const language = typeof body.language === "string" ? body.language : "";
    const stdin = typeof body.stdin === "string" ? body.stdin : "";

    if (!code.trim()) return send(res, 400, { error: "No code provided." });
    if (code.length > MAX_CODE) return send(res, 400, { error: "Code is too long (max 12,000 characters)." });
    if (stdin.length > MAX_INPUT) return send(res, 400, { error: "Input is too long (max 10,000 characters)." });
    if (!RUNTIMES[language]) return send(res, 400, { error: "Unsupported execution language. Supported: Python, JavaScript, Java, C++." });

    if (activeRuns >= MAX_CONCURRENT_RUNS) return send(res, 429, { error: "Executor is busy. Try again shortly." });
    activeRuns += 1;
    try {
      const result = await runInContainer({ code, language, stdin });
      return send(res, 200, result);
    } finally {
      activeRuns -= 1;
    }
  } catch (error) {
    return send(res, 400, { error: error instanceof Error ? error.message : "Execution request failed." });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Aura isolated executor listening on ${PORT}`);
});
