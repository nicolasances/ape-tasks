import { APIOptions, TotoControllerConfig } from 'totoms';

export class ControllerConfig extends TotoControllerConfig {

    /**
     * The secrets holding the MongoDB credentials (nicolasances/toto-terra#62).
     */
    getMongoSecretNames(): { userSecretName: string; pwdSecretName: string; } | null {
        return {
            userSecretName: "ape-tasks-mongo-user",
            pwdSecretName: "ape-tasks-mongo-pswd",
        };
    }

    /**
     * @returns {string} the name of the MongoDB database of the service
     */
    getDBName(): string {
        return "apetasks";
    }

    /**
     * @returns {string} the name of the collection holding the task records
     */
    getTasksCollectionName(): string {
        return "tasks";
    }

    getProps(): APIOptions {
        return {}
    }

}
