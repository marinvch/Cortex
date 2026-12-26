// order.mjs — the one text order the index and its reports use.

/**
 * Code-unit order: the same on every machine. `localeCompare` asks the machine's own collation, so
 * two teammates indexing one tree on a Czech and an English system wrote different bytes, and
 * "same tree, same bytes" (index/AGENTS.md) was true of one machine at a time.
 */
export const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
