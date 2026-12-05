import { execFile } from "node:child_process";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { connect } from "node:tls";
import { promisify } from "node:util";
import type { ManagedConnection } from "./managed-database";

const exec = promisify(execFile);

// The schema engine's macOS certificate reader rejects this provider's CA.
// The remote socket always uses full verification. Prisma only sees an owner-only Unix socket.
export async function runManagedPrisma(connection: ManagedConnection, command: "status" | "deploy" | "diff") {
  const { url, ca } = connection;
  const directory = await mkdtemp(join(realpathSync("/tmp"), "unlink-prisma-"));
  const sockets = new Set<Socket>();
  const pending = new Set<Promise<void>>();
  let transportFailure = false;
  let closing = false;
  const server = createServer({ pauseOnConnect: true }, (local) => {
    function monitor(socket: Socket) {
      sockets.add(socket);
      socket.on("error", () => local.destroy());
      socket.once("close", () => sockets.delete(socket));
    }
    monitor(local);
    if (sockets.size > 16) {
      local.destroy();
      return;
    }
    const raw = createConnection({ host: url.hostname, port: Number(url.port) });
    monitor(raw);
    raw.setTimeout(5000, () => raw.destroy(new Error("TLS handshake timed out")));
    const handshake = new AbortController();
    raw.once("close", () => handshake.abort());
    local.once("close", () => { handshake.abort(); raw.destroy(); });
    const relay = (async () => {
      await once(raw, "connect", { signal: handshake.signal });
      const response = once(raw, "data", { signal: handshake.signal });
      const request = Buffer.alloc(8);
      request.writeInt32BE(8);
      request.writeInt32BE(80877103, 4);
      raw.write(request);
      const [reply] = await response as [Buffer];
      if (reply.length !== 1 || reply[0] !== 83) throw new Error("Remote server did not accept TLS");
      const peer = connect({ socket: raw, servername: url.hostname, ca, rejectUnauthorized: true, minVersion: "TLSv1.3" });
      monitor(peer);
      peer.once("close", () => { handshake.abort(); local.destroy(); });
      await once(peer, "secureConnect", { signal: handshake.signal });
      if (!peer.authorized || local.destroyed) throw new Error("TLS authorization failed");
      raw.setTimeout(0);
      local.pipe(peer).pipe(local).resume();
    })().catch(() => {
      if (!closing) transportFailure = true;
      raw.destroy();
      local.destroy();
    }).finally(() => pending.delete(relay));
    pending.add(relay);
  });

  try {
    const socketPath = join(directory, ".s.PGSQL.5432");
    const started = once(server, "listening");
    server.listen(socketPath);
    await started;
    await chmod(socketPath, 0o600);
    const localUrl = new URL(url);
    localUrl.hostname = "localhost";
    localUrl.search = "";
    localUrl.searchParams.set("host", directory);
    localUrl.searchParams.set("sslmode", "disable");
    const args = command === "diff"
      ? ["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"]
      : ["migrate", command];
    const redact = (text: string) => text.replaceAll(url.password, "[redacted]")
      .replace(/postgres(?:ql)?:\/\/[^\s]+/g, "[redacted connection URI]");
    try {
      const result = await exec(process.execPath, ["node_modules/prisma/build/index.js", ...args], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", MIGRATION_DATABASE_URL: localUrl.toString() },
        timeout: 180000, maxBuffer: 1024 * 1024,
      });
      if (transportFailure) throw new Error("Remote TLS transport failure");
      return redact(result.stdout);
    } catch (error) {
      const child = error as { stdout?: string; stderr?: string; code?: number };
      const details = redact([child.stdout, child.stderr].filter(Boolean).join("\n"));
      if (command === "status" && !transportFailure && child.code === 1 &&
          details.includes("68 migrations found") && details.includes("Following migrations have not yet been applied:")) {
        return details;
      }
      const reason = transportFailure ? "remote TLS transport failed" : "Prisma returned a failure";
      throw new Error("Managed Prisma " + command + ": " + reason + (details ? "\n" + details : ""));
    }
  } finally {
    closing = true;
    for (const socket of sockets) socket.destroy();
    await Promise.allSettled(pending);
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}
