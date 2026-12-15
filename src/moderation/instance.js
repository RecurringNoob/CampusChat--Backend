/**
 * moderation/instance.js: the app-wide moderation service (MongoDB-backed).
 * `moderation` is a live binding; tests can swap it with _setModerationForTests().
 */
import { createModerationService } from "./moderation.service.js";
import { createMongoStore } from "./store.mongo.js";
import { revokeAllTokens } from "../auth/services/token.service.js";

export let moderation = createModerationService({ store: createMongoStore() });
moderation.setHooks({ revokeSessions: revokeAllTokens });

export const _setModerationForTests = (m) => { moderation = m; };
