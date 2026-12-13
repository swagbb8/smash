// SMASH brand library: the approved company style and its artwork (logos in every tone a product needs).
// Artwork is company material only; customer uploads never go here. Every version is kept (orders point at a sha256).
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import sharp from "sharp";

export type Tone = "DARK_ON_LIGHT" | "LIGHT_ON_DARK" | "MONO_BLACK" | "MONO_WHITE" | "ORIGINAL";

export const DEFAULT_STYLE = {
  name: "SMASH",
  colors: { ink: "#15133d", cobalt: "#2b36f5", volt: "#ffdc2e", white: "#ffffff" },
  fonts: ["Archivo Black Expanded (wordmark, outlined)", "Archivo (text)"],
  slogans: ["Built to smash it.", "Smash the everyday."],
};

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MIN_PRINT_WIDTH_PX = 1500;

export const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export async function brandStyle(db: PrismaClient) {
  return db.brandSettings.upsert({ where: { id: "brand" }, update: {}, create: { id: "brand", ...DEFAULT_STYLE } });
}

export async function styleApproved(db: PrismaClient): Promise<{ ok: boolean; version: number }> {
  const s = await brandStyle(db);
  return { ok: !!s.styleApprovedAt, version: s.styleVersion };
}

/** Approve the whole style at once (not product by product). Changing artwork bumps the version and clears approval. */
export async function approveStyle(db: PrismaClient, approve: boolean) {
  await brandStyle(db);
  return db.brandSettings.update({ where: { id: "brand" }, data: { styleApprovedAt: approve ? new Date() : null } });
}

/** Stores one piece of artwork (idempotent by content hash). New artwork replaces the same key, tone and format. */
export async function saveAsset(db: PrismaClient, a: { key: string; tone: Tone; bytes: Buffer; source?: "generated" | "upload" }) {
  const hash = sha256(a.bytes);
  const existing = await db.brandAsset.findUnique({ where: { sha256: hash } });
  if (existing) return existing;
  const isSvg = looksLikeSvg(a.bytes);
  const meta = await sharp(a.bytes).metadata();
  const format = isSvg ? "svg" : "png";
  const prev = await db.brandAsset.findFirst({ where: { key: a.key, tone: a.tone, format }, orderBy: { version: "desc" } });
  return db.$transaction(async (tx) => {
    await tx.brandAsset.updateMany({ where: { key: a.key, tone: a.tone, format, active: true }, data: { active: false } });
    const created = await tx.brandAsset.create({
      data: {
        key: a.key, tone: a.tone, format: isSvg ? "svg" : "png", mime: isSvg ? "image/svg+xml" : "image/png",
        widthPx: meta.width ?? 0, heightPx: meta.height ?? 0, sha256: hash, bytes: new Uint8Array(a.bytes),
        version: (prev?.version ?? 0) + 1, source: a.source ?? "generated",
      },
    });
    // New artwork means the approved style no longer matches what would be printed.
    if (prev) await tx.brandSettings.update({ where: { id: "brand" }, data: { styleVersion: { increment: 1 }, styleApprovedAt: null } });
    return created;
  });
}

/** The active print file (PNG) for a key and tone. */
export async function printAsset(db: PrismaClient, key: string, tone: Tone) {
  return db.brandAsset.findFirst({ where: { key, tone, format: "png", active: true }, orderBy: { version: "desc" } });
}

export function looksLikeSvg(b: Buffer): boolean {
  const head = b.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"));
}
const isPng = (b: Buffer) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

/** Rejects anything that is not a plain PNG or a static SVG (no scripts, external references, embedded HTML or entities). */
export function uploadProblem(b: Buffer): string | null {
  if (b.length === 0) return "The file is empty.";
  if (b.length > MAX_UPLOAD_BYTES) return "The file is larger than 5 MB.";
  if (isPng(b)) return null;
  if (!looksLikeSvg(b)) return "Use an SVG or PNG file.";
  const t = b.toString("utf8");
  if (/<script|<foreignObject|<!ENTITY|<!DOCTYPE|\son[a-z]+\s*=|javascript:|(?:xlink:)?href\s*=\s*["'](?!#)|url\(\s*["']?(?!#)/i.test(t)) {
    return "This SVG contains scripts, links or embedded content. Export it again as a plain SVG.";
  }
  return null;
}

/**
 * Makes the plain background of an uploaded logo transparent: if the four corners share one opaque colour, every pixel of
 * that colour connected to the edge is cleared (enclosed areas of the same colour, such as the inside of an O, are kept
 * only if they do not touch the outside). Returns null when there is no uniform background to remove.
 */
export async function removeUniformBackground(png: Buffer, tolerance = 18): Promise<Buffer | null> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const at = (x: number, y: number) => (y * w + x) * 4;
  const corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)];
  const [r0, g0, b0, a0] = [data[corners[0]], data[corners[0] + 1], data[corners[0] + 2], data[corners[0] + 3]];
  if (a0 < 250) return null; // already transparent
  const near = (i: number) => data[i + 3] > 0 && Math.abs(data[i] - r0) <= tolerance && Math.abs(data[i + 1] - g0) <= tolerance && Math.abs(data[i + 2] - b0) <= tolerance;
  if (!corners.every(near)) return null;
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number) => { const p = y * w + x; if (!seen[p] && near(p * 4)) { seen[p] = 1; stack.push(p); } };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const p = stack.pop()!;
    data[p * 4 + 3] = 0;
    const x = p % w, y = (p - x) / w;
    if (x > 0) push(x - 1, y); if (x < w - 1) push(x + 1, y); if (y > 0) push(x, y - 1); if (y < h - 1) push(x, y + 1);
  }
  return sharp(data, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}

/** Average brightness (0 to 1) of the visible pixels, and whether the artwork is a single colour. */
export async function inkProfile(png: Buffer): Promise<{ luminance: number; singleColor: boolean }> {
  const { data } = await sharp(png).ensureAlpha().resize({ width: 400, withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  let n = 0, sum = 0; const colors = new Set<string>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    n++; sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    colors.add(`${data[i] >> 5},${data[i + 1] >> 5},${data[i + 2] >> 5}`);
  }
  return { luminance: n ? sum / n : 1, singleColor: colors.size <= 3 };
}

/** Recolours every visible pixel of a single-colour logo (keeps the shape and anti-aliasing exactly). */
export async function recolor(png: Buffer, hex: string): Promise<Buffer> {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) { data[i] = r; data[i + 1] = g; data[i + 2] = b; }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

/**
 * Turns an uploaded logo into the library: the untouched original, a transparent print file, and the opposite tone when the
 * logo is one colour (a multi-colour logo is never recoloured; the owner uploads the other version instead).
 */
export async function ingestUpload(db: PrismaClient, file: Buffer): Promise<{ saved: string[]; notes: string[] }> {
  const problem = uploadProblem(file);
  if (problem) throw new Error(problem);
  const notes: string[] = [];
  await saveAsset(db, { key: "upload", tone: "ORIGINAL", bytes: file, source: "upload" });
  const saved = ["original"];
  let png = looksLikeSvg(file) ? await sharp(file, { density: 600 }).resize({ width: 4500, withoutEnlargement: false }).png().toBuffer() : file;
  const meta = await sharp(png).metadata();
  if ((meta.width ?? 0) < MIN_PRINT_WIDTH_PX) notes.push(`The PNG is ${meta.width}px wide; ${MIN_PRINT_WIDTH_PX}px or more prints sharply. An SVG is best.`);
  const cleared = await removeUniformBackground(png);
  if (cleared) { png = cleared; notes.push("Removed the plain background."); }
  const ink = await inkProfile(png);
  const tone: Tone = ink.luminance < 0.5 ? "DARK_ON_LIGHT" : "LIGHT_ON_DARK";
  await saveAsset(db, { key: "upload", tone, bytes: png, source: "upload" });
  saved.push(tone);
  if (ink.singleColor) {
    const other: Tone = tone === "DARK_ON_LIGHT" ? "LIGHT_ON_DARK" : "DARK_ON_LIGHT";
    await saveAsset(db, { key: "upload", tone: other, bytes: await recolor(png, other === "LIGHT_ON_DARK" ? "#ffffff" : DEFAULT_STYLE.colors.ink), source: "upload" });
    saved.push(other);
  } else {
    notes.push("The logo has several colours, so it was not recoloured for dark products. Upload a light version for those.");
  }
  return { saved, notes };
}
