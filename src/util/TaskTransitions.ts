import { TaskStatus } from "../model/Task";

/**
 * The statuses a task can move to, by current status. COMPLETED is terminal. ERRORED is retryable (Pub/Sub redelivery).
 */
const TRANSITIONS: { [from in TaskStatus]: TaskStatus[] } = {
    REQUESTED: ["STARTED", "ERRORED"],
    STARTED: ["STARTED", "COMPLETED", "ERRORED"],
    ERRORED: ["STARTED"],
    COMPLETED: [],
};

/**
 * Checks whether a task can move from one status to another.
 *
 * @param {TaskStatus} from - the current status
 * @param {TaskStatus} to - the status the agent reports
 *
 * @returns {boolean} true if the transition is allowed
 */
export function canTransition(from: TaskStatus, to: TaskStatus): boolean {

    return TRANSITIONS[from].includes(to);
}
