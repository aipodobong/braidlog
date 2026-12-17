/**
 * The folder tree's geometry, as numbers the sidebar and its tests can agree on.
 *
 * The tree used to be indented twice — once by `depth * 10` on the row and again by a wrapper's
 * `margin-left` — and the guide line sat wherever that wrapper happened to begin, so a child's
 * line pointed at nothing and the "전체" row did not share the folders' left edge. Every position
 * is now derived from the depth alone:
 *
 *   · a row's left padding is `inset(depth)`;
 *   · the chevron (or the spacer that stands in for it) takes `SLOT` px, so the folder icon starts
 *     at `inset(depth) + SLOT` for every row, including "전체";
 *   · the vertical guide for a row's children sits on that row's chevron centre, and a child's
 *     horizontal tick runs from the guide to the child's own chevron — a corner, the way a file
 *     tree reads.
 */

/** px from the folder section's left edge to a row's box. */
export const FOLDER_TREE_BASE = 6;
/** px one folder level adds. */
export const FOLDER_TREE_STEP = 18;
/** px the chevron column (or the spacer standing in for it) takes in every row. */
export const FOLDER_TREE_SLOT = 20;

/** A row's left padding at `depth` (0 = a top-level folder, and the "전체" row). */
export function folderRowInset(depth: number): number {
  return FOLDER_TREE_BASE + Math.max(0, depth) * FOLDER_TREE_STEP;
}

/** Where the children's vertical guide sits, measured from the row's left edge. */
export function folderGuideInset(depth: number): number {
  return folderRowInset(depth) + FOLDER_TREE_SLOT / 2;
}

/** How far a child's horizontal tick reaches (from the guide to its own chevron). */
export function folderTickWidth(): number {
  return FOLDER_TREE_STEP - FOLDER_TREE_SLOT / 2;
}

/** One vertical hairline a row draws: the level it belongs to, and whether it is an elbow. */
export type GuideSegment = { level: number; half: boolean };

/**
 * The vertical segments a row at `depth` has to draw.
 *
 * `ancestorsLast[k]` says the row's ancestor at depth `k` was the last of its siblings — an
 * ancestor in the last place ends that branch, so its spine does not continue through the rows
 * below it. The row's own parent is the exception: its spine reaches this row, full height when
 * another sibling follows and halfway (the elbow) when this row is the last one.
 */
export function folderGuideSegments(depth: number, isLast: boolean, ancestorsLast: boolean[] = []): GuideSegment[] {
  const segments: GuideSegment[] = [];
  for (let level = 0; level < depth; level += 1) {
    if (level === depth - 1) {
      segments.push({ level, half: isLast });
      continue;
    }
    if (ancestorsLast[level + 1]) continue;
    segments.push({ level, half: false });
  }
  return segments;
}
