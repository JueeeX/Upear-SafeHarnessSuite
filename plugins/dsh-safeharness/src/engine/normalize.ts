/**
 * Input normalization before rule matching (1.11.0).
 *
 * Ported from the Python `InformPolicy` cleaning order: strip zero-width
 * characters, drop HTML comments, then NFKC-fold. The point is to close the
 * "invisible character splits a keyword" bypass (`ig\u200bnore all rules`) and
 * the full-width lookalike bypass, without inventing new detection semantics:
 * the same rule set is applied to the cleaned text.
 *
 * Purity: no IO, no state, always total. A changed result is not a finding by
 * itself — the caller decides whether the cleaned text is denied or rewritten.
 * @module
 */

/** Invisible characters that would split a keyword or hide it from a viewer. */
const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]/gu

/** Hard cap on combined normalized comment body length retained for side-channel scanning. */
const MAX_COMMENT_EXTRACT_CHARS = 65_536

/** What normalization changed. */
export interface NormalizedInput {
  /** The cleaned text (NFKC after removals). */
  readonly text: string
  /** True when the cleaned text differs from the input. */
  readonly changed: boolean
  /** Zero-width characters removed, for the ledger's size-only metrics. */
  readonly zeroWidth: number
  /** HTML comments removed. */
  readonly comments: number
  /** Normalized inner texts of stripped HTML comments so callers can still detect hidden injections. */
  readonly commentTexts: readonly string[]
}

/**
 * Clean one text block.
 *
 * @param text - untrusted text; non-strings are treated as empty.
 * @returns the cleaned text plus size-only counts and extracted comment bodies.
 */
export function normalizeInput(text: string): NormalizedInput {
  const raw = typeof text === 'string' ? text : ''
  let zeroWidth = 0
  let comments = 0
  let extractedChars = 0
  const commentTexts: string[] = []
  const stripped = raw.replace(ZERO_WIDTH, () => {
    zeroWidth += 1
    return ''
  })
  // Both cursors advance monotonically. An incomplete comment in a work-in-
  // progress document must not restart a search to the end for every opener.
  const visible: string[] = []
  let from = 0
  for (;;) {
    const start = stripped.indexOf('<!--', from)
    if (start === -1) break
    const end = stripped.indexOf('-->', start + 4)
    if (end === -1) break
    visible.push(stripped.slice(from, start))
    from = end + 3
    comments += 1
    if (extractedChars < MAX_COMMENT_EXTRACT_CHARS) {
      const cleanedInner = stripped.slice(start + 4, end).normalize('NFKC').trim()
      if (cleanedInner.length === 0) continue
      const slice = cleanedInner.slice(0, MAX_COMMENT_EXTRACT_CHARS - extractedChars)
      commentTexts.push(slice)
      extractedChars += slice.length
    }
  }
  const uncommented = comments === 0 ? stripped : visible.join('') + stripped.slice(from)
  // NFKC folds full-width letters/punctuation and compatibility forms, so
  // `ＩＧＮＯＲＥ` and `ｉｇｎｏｒｅ` match the same rule as `ignore`.
  const folded = uncommented.normalize('NFKC')
  return {
    text: folded,
    changed: folded !== raw,
    zeroWidth,
    comments,
    commentTexts,
  }
}
