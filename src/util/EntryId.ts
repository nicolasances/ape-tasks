export const ENTRY_ID_FORMAT = /^\d+-\d+$/;         // Format of a stream entry id: {milliseconds}-{sequence}.

/**
 * Compares two entry ids the way a stream orders them: by milliseconds, then by sequence.
 *
 * @param {string} entryId - a valid entry id
 * @param {string} cursor - a valid entry id
 *
 * @returns {boolean} true if entryId comes strictly after cursor
 */
export function isEntryIdAfter(entryId: string, cursor: string): boolean {

    const [ms, seq] = entryId.split("-").map(BigInt);
    const [cursorMs, cursorSeq] = cursor.split("-").map(BigInt);

    return ms > cursorMs || (ms === cursorMs && seq > cursorSeq);
}
