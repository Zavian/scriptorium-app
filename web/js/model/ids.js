/**
 * ids.js -- identifiers for model objects.
 *
 * Ids are opaque strings with a human-readable prefix, because the day you
 * read a save file by hand you want to know whether `b7k2...` is a block or a
 * handout. They only need to be unique within one document: everything
 * cross-references by id inside a single save file.
 *
 * Not crypto. `crypto.randomUUID()` would work too, but the prefix is worth
 * more here than the entropy.
 */

let counter = 0;

/**
 * @param {string} prefix Short tag, e.g. 'blk', 'ho', 'cnt'.
 * @returns {string}
 */
export function newId(prefix) {
  counter += 1;
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${counter.toString(36)}${random}`;
}
