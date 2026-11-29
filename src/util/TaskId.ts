import { randomBytes } from "crypto";

/**
 * Mints the id of a new task, in the format YYYY.MM.DD-<hash>, e.g. 2026.11.29-3f9a1c7e.
 *
 * The id is also the name of the Task Folder in the agents-data bucket, so it is meant to be readable and to sort chronologically.
 *
 * Rules:
 * - the date is the UTC date of the given instant.
 * - the hash is 8 lowercase random hex chars. It is not a content hash: the same payload submitted twice is two tasks, with two ids.
 * - no collision check: ~4 billion values per day make a collision negligible at our volume.
 *
 * @param {Date} now - the instant at which the task is requested. Passed in so that the function is testable.
 *
 * @returns {string} the new task id
 */
export function newTaskId(now: Date): string {

    const year = now.getUTCFullYear().toString().padStart(4, "0");
    const month = (now.getUTCMonth() + 1).toString().padStart(2, "0");
    const day = now.getUTCDate().toString().padStart(2, "0");
    const hash = randomBytes(4).toString("hex");

    return `${year}.${month}.${day}-${hash}`;
}
