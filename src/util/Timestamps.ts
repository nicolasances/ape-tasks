const ISO_8601_WITH_TIMEZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Checks that a value is an ISO 8601 date-time string with a timezone, and a real date.
 *
 * @param {any} value - the value to check
 *
 * @returns {boolean} true if valid
 */
export function isIsoTimestamp(value: any): boolean {

    return typeof value === "string" && ISO_8601_WITH_TIMEZONE.test(value) && !isNaN(Date.parse(value));
}
