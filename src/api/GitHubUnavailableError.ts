/**
 * GitHub could not give an answer: the request failed or timed out, GitHub answered with an error status, or the answer is not what GitHub documents.
 *
 * The message never contains the token.
 */
export class GitHubUnavailableError extends Error {

    readonly status?: number;       // The HTTP status GitHub answered with. Absent if there was no answer.
    readonly cause?: unknown;       // The underlying error, if any.

    /**
     * @param {GitHubUnavailableErrorInput} input - what went wrong, the status if GitHub answered, and the underlying error if any
     */
    constructor({ message, status, cause }: GitHubUnavailableErrorInput) {

        super(message);

        this.name = "GitHubUnavailableError";
        this.status = status;
        this.cause = cause;
    }
}

interface GitHubUnavailableErrorInput {
    message: string;                // What went wrong.
    status?: number;                // The HTTP status GitHub answered with.
    cause?: unknown;                // The underlying error.
}
