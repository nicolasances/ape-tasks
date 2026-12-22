const MIN_LIMIT = 1;        // Smallest limit a request may ask for.
const MAX_LIMIT = 100;      // Largest limit a request may ask for.

/**
 * Reads an optional "limit" query parameter: an integer from 1 to 100.
 *
 * @param {ParseLimitInput} input - the raw value, the default, and the list the problems are added to
 *
 * @returns {number} the limit, or the default if the parameter is absent. The default also stands in for an invalid value, after the problem is reported.
 */
export function parseLimit({ raw, defaultLimit, problems }: ParseLimitInput): number {

    if (raw === undefined) return defaultLimit;

    if (typeof raw !== "string" || !/^\d+$/.test(raw) || Number(raw) < MIN_LIMIT || Number(raw) > MAX_LIMIT) {

        problems.push(`limit must be an integer from ${MIN_LIMIT} to ${MAX_LIMIT}`);

        return defaultLimit;
    }

    return Number(raw);
}

/**
 * Reads an optional text query parameter, trimmed. An empty text is refused.
 *
 * @param {ParseOptionalTextInput} input - the raw value, the name of the parameter, and the list the problems are added to
 *
 * @returns {string | undefined} the trimmed text, or undefined if the parameter is absent or invalid (after the problem is reported)
 */
export function parseOptionalText({ raw, parameterName, problems }: ParseOptionalTextInput): string | undefined {

    if (raw === undefined) return undefined;

    if (typeof raw !== "string") {

        problems.push(`${parameterName} must be a single text`);

        return undefined;
    }

    if (raw.trim() === "") {

        problems.push(`${parameterName} must not be empty`);

        return undefined;
    }

    return raw.trim();
}

interface ParseLimitInput {
    raw: unknown;               // The value of the query parameter, as Express parsed it.
    defaultLimit: number;       // The limit to use when the parameter is absent.
    problems: string[];         // Where a problem with the value is added.
}

interface ParseOptionalTextInput {
    raw: unknown;               // The value of the query parameter, as Express parsed it.
    parameterName: string;      // The name of the parameter, for the problem message.
    problems: string[];         // Where a problem with the value is added.
}
