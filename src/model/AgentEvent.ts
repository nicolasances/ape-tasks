import { isNonBlankString } from "../util/TaskTypes";
import { isIsoTimestamp } from "../util/Timestamps";

/**
 * One harness-agnostic record of something an agent did, as sent by the agent and stored in the task stream.
 * See docs/features/F03-agent-reasoning-stream.md §5.1.
 */
export interface AgentEvent {
    runId: string;              // Id of the run, minted by the agent at the start of the run.
    seq: number;                // Counter within the run, from 0, increasing by one per event. Used to drop duplicates.
    ts: string;                 // ISO 8601 time, with timezone, at which the agent produced the event.
    kind: string;               // One of AGENT_EVENT_KINDS. The other fields depend on it.
    [field: string]: any;       // The fields of the kind, see KIND_FIELDS.
}

/**
 * An event with the id of the stream entry it was stored in. This is what is archived to GCS and returned by GET /events.
 */
export interface ArchivedEvent extends AgentEvent {
    entryId: string;            // Id of the entry in the task stream. Doubles as the cursor of GET /events.
}

/**
 * A check on one field: returns what is wrong with the value ("must be …"), or null if it is valid.
 */
type FieldCheck = (value: any) => string | null;

/**
 * The rule of one field: whether it is required and how its value is checked.
 */
interface FieldRule {
    required: boolean;          // True if the field must be present.
    check: FieldCheck;          // The check of its value.
}

const isObject = (value: any) => typeof value === "object" && value !== null && !Array.isArray(value);

const nonBlankString: FieldCheck = (value) => isNonBlankString(value) ? null : "must be a non-blank string";
const string: FieldCheck = (value) => typeof value === "string" ? null : "must be a string";
const boolean: FieldCheck = (value) => typeof value === "boolean" ? null : "must be a boolean";
const integer: FieldCheck = (value) => Number.isInteger(value) ? null : "must be an integer";
const object: FieldCheck = (value) => isObject(value) ? null : "must be an object";
const seq: FieldCheck = (value) => Number.isInteger(value) && value >= 0 ? null : "must be an integer ≥ 0";
const timestamp: FieldCheck = (value) => isIsoTimestamp(value) ? null : "must be an ISO 8601 string with a timezone";
const noticeLevel: FieldCheck = (value) => ["info", "warn", "error"].includes(value) ? null : "must be one of info, warn, error";

const required = (check: FieldCheck): FieldRule => ({ required: true, check });
const optional = (check: FieldCheck): FieldRule => ({ required: false, check });

/**
 * Fields every event has, whatever its kind. `kind` itself is checked separately.
 */
const COMMON_FIELDS: { [field: string]: FieldRule } = {
    runId: required(nonBlankString),
    seq: required(seq),
    ts: required(timestamp),
};

/**
 * Fields of each kind of event. The keys are the supported kinds.
 */
const KIND_FIELDS: { [kind: string]: { [field: string]: FieldRule } } = {
    "run.started": { agentType: required(nonBlankString), harness: required(nonBlankString), model: optional(nonBlankString) },
    "thinking": { text: required(string) },
    "text": { text: required(string) },
    "tool_call": { toolCallId: required(nonBlankString), name: required(nonBlankString), input: required(object) },
    "tool_result": { toolCallId: required(nonBlankString), isError: required(boolean), content: required(string), truncated: optional(boolean) },
    "notice": { level: required(noticeLevel), text: required(string) },
    "run.ended": { exitCode: required(integer), outcome: required(nonBlankString), usage: optional(object) },
};

export const AGENT_EVENT_KINDS = Object.keys(KIND_FIELDS);

/**
 * Validates the shape of one event: the common fields, the kind, and the fields of that kind.
 *
 * Rules:
 * - kind must be one of AGENT_EVENT_KINDS. The fields of the kind are only checked when the kind is supported.
 * - fields that are neither common nor of the event's kind are rejected.
 * - sizes and the order of seq in a batch are not checked here: they depend on the batch.
 *
 * @param {any} event - the event, as received
 * @param {string} path - where the event is in the request, used in the messages (e.g. "events[3]")
 *
 * @returns {string[]} the list of problems, empty if the event is valid
 */
export function validateAgentEvent(event: any, path: string): string[] {

    if (!isObject(event)) return [`${path} must be an object`];

    const kind = event.kind;
    const problems = checkFields(event, path, COMMON_FIELDS);

    if (kind === undefined) problems.push(`${path}.kind is required`);
    else if (typeof kind !== "string" || !Object.prototype.hasOwnProperty.call(KIND_FIELDS, kind)) problems.push(`${path}.kind "${kind}" is not supported. Supported: ${AGENT_EVENT_KINDS.join(", ")}`);
    else problems.push(...checkFields(event, path, KIND_FIELDS[kind]), ...unknownFields(event, path, KIND_FIELDS[kind]));

    return problems;
}

/**
 * Checks the given fields of an event against their rules.
 *
 * @param {any} event - the event object
 * @param {string} path - where the event is in the request
 * @param {object} rules - the rules of the fields to check, by field name
 *
 * @returns {string[]} the list of problems
 */
function checkFields(event: any, path: string, rules: { [field: string]: FieldRule }): string[] {

    const problems: string[] = [];

    for (const field of Object.keys(rules)) {

        if (!(field in event)) {
            if (rules[field].required) problems.push(`${path}.${field} is required`);
            continue;
        }

        const problem = rules[field].check(event[field]);

        if (problem) problems.push(`${path}.${field} ${problem}`);
    }

    return problems;
}

/**
 * Lists the fields of an event that are neither common fields, nor `kind`, nor fields of its kind.
 *
 * @param {any} event - the event object
 * @param {string} path - where the event is in the request
 * @param {object} kindRules - the rules of the fields of the event's kind
 *
 * @returns {string[]} one problem per unknown field
 */
function unknownFields(event: any, path: string, kindRules: { [field: string]: FieldRule }): string[] {

    return Object.keys(event).filter(field => field !== "kind" && !(field in COMMON_FIELDS) && !(field in kindRules)).map(field => `Unknown field: ${path}.${field}`);
}
