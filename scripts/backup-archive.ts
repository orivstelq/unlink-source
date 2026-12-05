import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { appendFile, link, lstat, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
const magic = Buffer.from("UNLINKED-BACKUP-1\n");

/** Publish only completed private files, atomically and without replacing existing paths.
 * A hard process kill can leave a private staging directory: the job supervisor must
 * clean its own abandoned workspace. This is not a power-loss durability guarantee.
 */
export async function publishPrivateArtifact(destination: string, produce: (stage: string) => Promise<void>) {
  const parent = await realpath(dirname(resolve(destination))), target = join(parent, basename(destination));
  try {
    await lstat(target);
    throw Object.assign(new Error("Archive destination already exists"), { code: "EEXIST" });
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const directory = await mkdtemp(join(parent, ".unlink-archive-")), stage = join(directory, "pending");
  try {
    await writeFile(stage, Buffer.alloc(0), { flag: "wx", mode: 0o600 });
    await produce(stage);
    const file = await open(stage, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const metadata = await file.stat();
      if (!metadata.isFile() || metadata.mode & 0o077) throw new Error("Invalid private artifact");
      await file.sync();
    } finally { await file.close(); }
    // Unlike rename, link fails if a concurrent writer has published this name.
    await link(stage, target);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function encryptArchive(source: string, destination: string, key: Buffer) {
  if (key.length !== 32) throw new Error("256-bit archive key required");
  await publishPrivateArtifact(destination, async stage => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(magic);
    await writeFile(stage, Buffer.concat([magic, iv]), { mode: 0o600 });
    await pipeline(createReadStream(source), cipher, createWriteStream(stage, { flags: "a" }));
    await appendFile(stage, cipher.getAuthTag());
  });
}
export async function decryptArchive(source: string, destination: string, key: Buffer) {
  if (key.length !== 32) throw new Error("256-bit archive key required");
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await file.stat(); const header = Buffer.alloc(magic.length + 12); const tag = Buffer.alloc(16);
    if (metadata.size < header.length + tag.length || metadata.mode & 0o077 || !metadata.isFile()) throw new Error("Invalid private archive");
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length || (await file.read(tag, 0, tag.length, metadata.size - tag.length)).bytesRead !== tag.length) throw new Error("Truncated archive");
    if (!header.subarray(0, magic.length).equals(magic)) throw new Error("Archive format mismatch");
    const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(magic.length)); decipher.setAAD(magic); decipher.setAuthTag(tag);
    await publishPrivateArtifact(destination, async stage => {
      // Read the same opened inode whose header/tag/permissions were checked.
      // No final plaintext path is published until GCM final authentication passes.
      if (metadata.size === header.length + tag.length) {
        await writeFile(stage, decipher.final());
      } else {
        await pipeline(file.createReadStream({ start: header.length, end: metadata.size - 17, autoClose: false }), decipher, createWriteStream(stage, { flags: "a" }));
      }
    });
  } finally { await file.close(); }
}
export async function archiveChecksum(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.mode & 0o077) throw new Error("Archive must be a private regular file");
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest("hex");
  } finally { await file.close(); }
}
