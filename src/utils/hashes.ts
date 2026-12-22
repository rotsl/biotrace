import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
export function sha256File(filePath: string): string | null {
  try {
    const data = fs.readFileSync(filePath);
    const hash = crypto.createHash("sha256");
    hash.update(data);
    return `sha256:${hash.digest("hex")}`;
  } catch {
    return null;
  }
}
export function sha256String(content: string): string {
  return `sha256:${crypto.createHash("sha256").update(content, "utf-8").digest("hex")}`;
}

export function sha256WorkspaceFile(filePath: string, workspace: string): string {
  const root = fs.realpathSync(workspace);
  const resolved = fs.realpathSync(path.resolve(workspace, filePath));
  const relative = path.relative(root, resolved);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    throw new Error("Path escapes workspace");
  if (!fs.statSync(resolved).isFile()) throw new Error("Path is not a regular file");
  const fd = fs.openSync(resolved, "r");
  try {
    const hash = crypto.createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytes: number;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0)
      hash.update(buffer.subarray(0, bytes));
    return `sha256:${hash.digest("hex")}`;
  } finally {
    fs.closeSync(fd);
  }
}
