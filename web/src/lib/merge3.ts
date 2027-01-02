type Edit = { start: number; end: number; lines: string[]; mine: boolean };
export type Choice = "mine" | "theirs" | "manual";
export interface Conflict {
  id: number;
  baseStart: number;
  baseEnd: number;
  mineLines: string[];
  theirsLines: string[];
  baseLines: string[];
  contextBefore: string[];
  contextAfter: string[];
}

// Myers shortest edit path. Trim common edges and bound trace memory on wholesale rewrites.
function edits(a: string[], b: string[], mine: boolean): Edit[] {
  let lo = 0, n = a.length, m = b.length;
  while (lo < n && lo < m && a[lo] === b[lo]) lo++;
  while (n > lo && m > lo && a[n - 1] === b[m - 1]) { n--; m--; }
  if (n === lo && m === lo) return [];
  const trace: Int32Array[] = [];
  function previous(d: number, k: number) {
    const prev = trace[d - 1];
    return k === -d || (k !== d && prev[k + d - 2] < prev[k + d]) ? k + 1 : k - 1;
  }
  for (let d = 0; d <= Math.min(2048, n + m - 2 * lo); d++) {
    const row = new Int32Array(2 * d + 1);
    trace.push(row);
    for (let k = -d; k <= d; k += 2) {
      const p = previous(d, k);
      let x = d ? trace[d - 1][p + d - 1] + Number(p < k) : lo;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      row[k + d] = x;
      if (x !== n || y !== m) continue;
      const result: Edit[] = [];
      let end = n, targetEnd = m;
      for (let step = d; step > 0; step--) {
        const diagonal = previous(step, x - y);
        const px = trace[step - 1][diagonal + step - 1], py = px - diagonal;
        const editEnd = px + Number(diagonal < x - y);
        const editTargetEnd = py + Number(diagonal > x - y);
        if (editEnd < x) {
          if (step < d) result.push({ start: x, end, lines: b.slice(y, targetEnd), mine });
          end = editEnd;
          targetEnd = editTargetEnd;
        }
        x = px;
        y = py;
      }
      result.push({ start: lo, end, lines: b.slice(lo, targetEnd), mine });
      return result.reverse();
    }
  }
  // Conservative fallback: never silently discard a competing change.
  return [{ start: lo, end: n, lines: b.slice(lo, m), mine }];
}

export function merge3(base: string | null, mine: string, theirs: string) {
  const split = (s: string) => s ? s.split(/\r?\n/) : [];
  const a = split(base ?? ""), b = split(mine), c = split(theirs);
  const eol = (base ?? "").match(/\r?\n/)?.[0] ?? (mine + theirs).match(/\r?\n/)?.[0] ?? "\n";
  const conflicts: Conflict[] = [];
  const parts: (string[] | Conflict)[] = [];
  function conflict(start: number, end: number, mineLines: string[], theirsLines: string[]) {
    const item = { id: conflicts.length, baseStart: start, baseEnd: end, mineLines, theirsLines,
      baseLines: a.slice(start, end), contextBefore: a.slice(Math.max(0, start - 2), start), contextAfter: a.slice(end, end + 2) };
    conflicts.push(item);
    parts.push(item);
  }
  if (!base) conflict(0, 0, b, c);
  else {
    const changes = [...edits(a, b, true), ...edits(a, c, false)].sort((u, v) => u.start - v.start || u.end - v.end);
    let cursor = 0;
    for (let i = 0; i < changes.length;) {
      const first = changes[i], start = first.start;
      let end = first.end;
      parts.push(a.slice(cursor, start));
      const group = [first];
      i++;
      // Adjacent replacements are independent. Two inserts at the same boundary compete.
      while (i < changes.length && (changes[i].start < end || (start === end && changes[i].start === start && changes[i].end === end))) {
        end = Math.max(end, changes[i].end);
        group.push(changes[i++]);
      }
      function side(isMine: boolean) {
        let pos = start;
        const chunks: string[][] = [];
        for (const e of group) if (e.mine === isMine) {
          chunks.push(a.slice(pos, e.start), e.lines);
          pos = e.end;
        }
        return chunks.concat([a.slice(pos, end)]).flat();
      }
      if (group.length === 1) parts.push(first.lines);
      else {
        const left = side(true), right = side(false);
        if (left.length === right.length && left.every((v, j) => v === right[j])) parts.push(left);
        else if (group.every(e => e.lines.length === e.end - e.start)) {
          // A shared replacement can touch a unilateral edit in the same Myers hunk.
          // Split only where line correspondence is unambiguous.
          const shared: string[] = [];
          let unresolved = -1;
          for (let j = 0; j <= left.length; j++) {
            const original = a[start + j];
            if (j < left.length && left[j] !== right[j] && left[j] !== original && right[j] !== original) {
              if (unresolved < 0) {
                parts.push(shared.splice(0));
                unresolved = j;
              }
              continue;
            }
            if (unresolved >= 0) {
              conflict(start + unresolved, start + j, left.slice(unresolved, j), right.slice(unresolved, j));
              unresolved = -1;
            }
            if (j < left.length) shared.push(left[j] === original ? right[j] : left[j]);
          }
          parts.push(shared);
        } else conflict(start, end, left, right);
      }
      cursor = end;
    }
    parts.push(a.slice(cursor));
  }
  function resolve(choices: Record<number, Choice>) {
    return parts.flatMap(p => {
      if (Array.isArray(p)) return p;
      if (choices[p.id] === "mine") return p.mineLines;
      if (choices[p.id] === "theirs") return p.theirsLines;
      return ["<<<<<<< mine", ...p.mineLines, "=======", ...p.theirsLines, ">>>>>>> theirs"];
    }).join(eol);
  }
  return { merged: resolve({}), conflicts, autoMerged: conflicts.length === 0, resolve };
}

export function hasMergeMarkers(body: string): boolean {
  if (!body.includes("<<<<<<< mine")) return false;
  let fence = "", span = 0, stage = 0;
  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
      continue;
    }
    if (marker && !span) {
      fence = marker[1];
      continue;
    }
    for (const tick of line.match(/`+/g) ?? []) {
      if (!span) span = tick.length;
      else if (span === tick.length) span = 0;
    }
    if (span) continue;
    if (line === "<<<<<<< mine") stage = 1;
    if (stage === 1 && line === "=======") stage = 2;
    if (stage === 2 && line === ">>>>>>> theirs") return true;
  }
  return false;
}
