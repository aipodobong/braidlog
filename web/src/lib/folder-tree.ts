/**
 * The folder tree's geometry, as numbers the sidebar and its tests can agree on.
 *
 * The tree used to be indented twice — once by `depth * 10` on the row and again by a wrapper's
 * `margin-left` — and the guide line sat wherever that wrapper happened to begin, so a child's
 * line pointed at nothing. Every position is now derived from the depth alone:
 *
 *   · a row's left padding is `inset(depth)`;
 *   · the chevron (or the spacer that stands in for it) takes `SLOT` px, so the folder icon starts
 *     at `inset(depth) + SLOT` for every row;
 *   · the vertical guide for a row's children sits on that row's chevron centre, and a child's
 *     horizontal tick runs from the guide to the child's own chevron — a corner, the way a file
 *     tree reads.
 *
 * Depth 0 is the list's root row, "전체". A top-level folder is depth 1, so it hangs one step to
 * the right of "전체" under the guide that drops from "전체"'s icon centre (├ / └), and a nested
 * folder is depth 2 under its parent's guide. The root row has no chevron, so its icon itself is
 * centred on the guide (`folderRootIconInset`), which puts the folder icons below it as close to
 * the line as the chevron column allows. "미분류" is not part of the tree: it is a sibling row
 * under its own hairline and keeps the root row's left edge.
 */

/** px from the folder section's left edge to a row's box. */
export const FOLDER_TREE_BASE = 6;
/** px one folder level adds. Tighter than the first pass (18) so children hug the line. */
export const FOLDER_TREE_STEP = 14;
/** px the chevron column (or the spacer standing in for it) takes in every row. */
export const FOLDER_TREE_SLOT = 14;
/** px the folder icon itself takes (`size-3.5`). */
export const FOLDER_TREE_ICON = 14;
/** px between the chevron slot (or the leaf spacer) and the label button (`gap-0.5`). */
export const FOLDER_TREE_ROW_GAP = 2;
/** px a leaf row reserves before its icon: there is no chevron to wait for, so it hugs the tick. */
export const FOLDER_TREE_LEAF_SLOT = 4;
/** The depth of the root row ("전체"); the first real folder level is one deeper. */
export const FOLDER_TREE_ROOT_DEPTH = 0;
/** The depth a top-level folder (`a`) is drawn at. */
export const FOLDER_TREE_TOP_LEVEL_DEPTH = 1;

/** A row's left padding at `depth` (0 = the "전체" root row, 1 = a top-level folder). */
export function folderRowInset(depth: number): number {
  return FOLDER_TREE_BASE + Math.max(0, depth) * FOLDER_TREE_STEP;
}

/** Where the children's vertical guide sits, measured from the row's left edge. */
export function folderGuideInset(depth: number): number {
  return folderRowInset(depth) + FOLDER_TREE_SLOT / 2;
}

/**
 * Where the root row's icon (and 미분류's, which shares the root's edge) starts: centred on the
 * guide that drops from it, so the icon sits on the line instead of a chevron slot to its right.
 */
export function folderRootIconInset(): number {
  return folderGuideInset(FOLDER_TREE_ROOT_DEPTH) - FOLDER_TREE_ICON / 2;
}

/** How far a child's horizontal tick reaches (from the guide to its own chevron). */
export function folderTickWidth(): number {
  return FOLDER_TREE_STEP - FOLDER_TREE_SLOT / 2;
}

/**
 * Where a row's folder icon starts, measured from the row's left edge: after the chevron slot
 * for a folder with children, and after the small leaf spacer for a folder without.
 */
export function folderIconInset(depth: number, hasChildren: boolean): number {
  return folderRowInset(depth) + (hasChildren ? FOLDER_TREE_SLOT : FOLDER_TREE_LEAF_SLOT) + FOLDER_TREE_ROW_GAP;
}

/** One vertical hairline a row draws: the level it belongs to, and whether it is an elbow. */
export type GuideSegment = { level: number; half: boolean };

/**
 * The vertical segments a row at `depth` has to draw.
 *
 * `ancestorsLast[k]` says the row's ancestor at depth `k` was the last of its siblings — an
 * ancestor in the last place ends that branch, so its spine does not continue through the rows
 * below it. The row's own parent is the exception: its spine reaches this row, full height when
 * another sibling follows and halfway (the elbow) when this row is the last one. Index 0 is the
 * root row, which has no level above it and no siblings, so it is never read.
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

/**
 * The `ancestorsLast` array a row at `depth` hands to its children: every index up to its own
 * depth keeps the answer it had, and the row's own last-place flag lands on its own depth, which
 * is the index its children read for the guide at this row's chevron.
 */
export function folderChildAncestors(ancestorsLast: boolean[], depth: number, isLast: boolean): boolean[] {
  const next = ancestorsLast.slice();
  next[depth] = isLast;
  return next;
}
