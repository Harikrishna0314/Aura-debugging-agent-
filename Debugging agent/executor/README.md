# Aura isolated code executor

This service runs untrusted snippets in disposable Docker containers. Keep it separate from the Next.js application.

## Requirements

- Linux host with Docker Engine.
- Docker images pulled before accepting requests.
- Private network path from Next.js server to executor.
- Strong random `EXECUTOR_TOKEN`, shared with Next.js server only.

## Build and start

From this directory:

```bash
docker pull python:3.12-alpine
docker pull node:22-alpine
docker pull eclipse-temurin:21-jdk-alpine
docker pull gcc:14
docker build -t aura-executor .
docker run -d --name aura-executor \
  --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:8080:8080 \
  -e EXECUTOR_TOKEN='replace-with-a-long-random-secret' \
  --tmpfs /tmp:rw,nosuid,size=1m \
  -v /var/run/docker.sock:/var/run/docker.sock \
  aura-executor
```

The Docker socket is highly privileged. Run this service on a dedicated execution host, do not expose port 8080 publicly, firewall it to the app server, and use a dedicated host/VM. For production, prefer a remote Docker Engine over mutually authenticated TLS rather than mounting the host socket. Do not run this service on the same host as sensitive workloads.

## Next.js environment

Set these server-only variables:

```env
EXECUTOR_URL=http://127.0.0.1:8080
EXECUTOR_TOKEN=replace-with-the-same-long-random-secret
```

Use the private executor URL reachable from the Next.js server. Never use a `NEXT_PUBLIC_` prefix.

## Security controls

Each run gets a fresh container with network and IPC disabled, 128 MiB memory, 0.5 CPU, 64 process limit, read-only root filesystem, bounded writable temporary filesystem, dropped Linux capabilities, no-new-privileges, non-root UID, 8 CPU-second ulimit, 10-second wall timeout, and 16 KiB combined output cap. Images use `--pull=never`; pull and update images out-of-band.

Initial runtimes: Python, JavaScript, Java, C++. Add other languages only after adding a pinned image, fixed compile/run command, and tests. Never accept image names, shell commands, filenames, or compiler flags from API callers.
