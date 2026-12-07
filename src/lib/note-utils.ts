export interface BlockItem {
  id: string;
  type: "h1" | "h2" | "h3" | "bullet" | "callout" | "p";
  text: string;
}

export function stripFrontmatter(md: string): string {
  return md.replace(/^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/, "").trim();
}

export function extractTitle(md: string): string {
  const clean = stripFrontmatter(md);
  for (const line of clean.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    return trimmed.replace(/^#{1,6}\s+/, "").slice(0, 120);
  }
  return "Untitled";
}

export function extractSummaryL0(md: string, maxChars = 200): string {
  const clean = stripFrontmatter(md)
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[`*_>#-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.slice(0, maxChars);
}

export function extractHeadingsL1(md: string): Array<{ level: number; text: string }> {
  const out: Array<{ level: number; text: string }> = [];
  let inFence = false;
  for (const line of stripFrontmatter(md).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (m) {
      out.push({ level: m[1].length, text: m[2].trim() });
    }
  }
  return out;
}

export function extractTags(md: string): string[] {
  const tags = new Set<string>();
  const re = /(?:^|\s)#([A-Za-z0-9_\-가-힣]+)/g;
  for (const m of md.matchAll(re)) {
    if (m[1]) tags.add(m[1]);
  }
  return [...tags];
}

export function markdownToBlocks(md: string): BlockItem[] {
  const lines = md.split(/\r?\n/);
  const blocks: BlockItem[] = [];
  let idx = 0;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    const id = `b${idx++}`;
    if (line.startsWith("### ")) blocks.push({ id, type: "h3", text: line.slice(4) });
    else if (line.startsWith("## ")) blocks.push({ id, type: "h2", text: line.slice(3) });
    else if (line.startsWith("# ")) blocks.push({ id, type: "h1", text: line.slice(2) });
    else if (line.startsWith("> ")) blocks.push({ id, type: "callout", text: line.slice(2) });
    else if (line.startsWith("- ") || line.startsWith("* ")) blocks.push({ id, type: "bullet", text: line.slice(2) });
    else blocks.push({ id, type: "p", text: line });
  }
  return blocks;
}

export function blocksToMarkdown(blocks: BlockItem[]): string {
  return blocks
    .map((b) => {
      switch (b.type) {
        case "h1":
          return `# ${b.text}`;
        case "h2":
          return `## ${b.text}`;
        case "h3":
          return `### ${b.text}`;
        case "callout":
          return `> ${b.text}`;
        case "bullet":
          return `- ${b.text}`;
        default:
          return b.text;
      }
    })
    .join("\n\n");
}

export interface BlockDiff {
  changed_blocks: BlockItem[];
  removed_block_ids: string[];
  unchanged_count: number;
}

/**
 * Block-granular diff between two markdown revisions.
 * Block ids are positional (`b0`, `b1`, ...), so an id present in both revisions
 * with the same text is unchanged; a missing id means the line was removed.
 */
export function diffBlocks(prevMd: string, nextMd: string): BlockDiff {
  const prev = markdownToBlocks(prevMd);
  const next = markdownToBlocks(nextMd);
  const prevById = new Map(prev.map((b) => [b.id, b.text]));
  const nextIds = new Set(next.map((b) => b.id));
  const changed: BlockItem[] = [];
  let unchanged = 0;
  for (const block of next) {
    const prevText = prevById.get(block.id);
    if (prevText === undefined || prevText !== block.text) changed.push(block);
    else unchanged++;
  }
  const removed = prev.filter((b) => !nextIds.has(b.id)).map((b) => b.id);
  return { changed_blocks: changed, removed_block_ids: removed, unchanged_count: unchanged };
}

/** Collect `[[Wikilink]]` targets (supports `[[Title|alias]]` and `[[Title#heading]]`). */
export function extractWikilinks(md: string): string[] {
  const out = new Set<string>();
  const re = /\[\[([^\[\]]{1,240})\]\]/g;
  for (const m of md.matchAll(re)) {
    const target = (m[1] ?? "").split("|")[0].split("#")[0].trim();
    if (target) out.add(target);
  }
  return [...out];
}

export function parseToonPayload(text: string): { content: string; tags?: string[]; actor?: string } {
  // Compact TOON line format: `@actor|tag1,tag2|body` or plain markdown
  const m = /^@([a-zA-Z0-9_-]+)\|([^|]*)\|([\s\S]+)$/.exec(text.trim());
  if (!m) return { content: text };
  const tags = m[2]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return { actor: m[1], tags, content: m[3].trim() };
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Minimal store-mode (uncompressed) ZIP builder for Obsidian vault export. */
export function buildStoreZip(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (bytes: Uint8Array) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  for (const file of files) {
    const nameBytes = enc.encode(file.name);
    const crc = crc32(file.data);
    const size = file.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    localChunks.push(local, file.data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    centralChunks.push(central);
    offset += local.length + size;
  }

  const centralSize = centralChunks.reduce((acc, c) => acc + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of [...localChunks, ...centralChunks, eocd]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
