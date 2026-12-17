// The route table in the order it was registered before the split. Hono matches in
// registration order, so this sequence is behaviour, not style.
import type { AppContext } from "../context.js";
import type { App, ApiPrefix } from "../types.js";
import { registerAgentGuideRoute, registerAgentStatsRoute, registerInsightRoute, registerMcpRoute } from "./agent.js";
import { registerAvatarRoutes } from "./avatars.js";
import { registerCommentShareRoutes } from "./comments.js";
import { registerChangesRoute, registerEventStreamRoutes } from "./events.js";
import { registerFileRoutes } from "./files.js";
import { registerGraphNodeRoute, registerGraphRoutes } from "./graph.js";
import { registerHealthRoute } from "./health.js";
import { registerIdentityRoutes, registerTokenRoutes } from "./identity.js";
import { registerImageProxyRoute } from "./image-proxy.js";
import { registerInboxRoutes } from "./inbox.js";
import { registerIngestRoute } from "./ingest.js";
import { registerLibraryRoutes } from "./library.js";
import { registerLegalRoutes } from "./legal.js";
import { registerNoteBlockRoutes, registerNoteDeleteRoutes, registerNoteLockRoutes, registerNoteReadRoute, registerNoteWriteRoutes } from "./notes.js";
import { registerPublicBlogRoutes } from "./public-blog.js";
import { registerPushRoutes } from "./push.js";
import { registerQueryRoute } from "./query.js";
import { registerSummaryRoute } from "./summary.js";
import { registerSyncRoute } from "./sync.js";
import { registerExportRoute, registerImportRoute, registerJsonExportRoutes } from "./transfer.js";

export function registerApiRoutes(app: App, prefix: ApiPrefix, ctx: AppContext): void {
registerHealthRoute(app, prefix, ctx);
registerIdentityRoutes(app, prefix, ctx);
registerTokenRoutes(app, prefix, ctx);
registerAvatarRoutes(app, prefix, ctx);
registerLibraryRoutes(app, prefix, ctx);
registerCommentShareRoutes(app, prefix, ctx);
registerFileRoutes(app, prefix, ctx);
registerImageProxyRoute(app, prefix, ctx);
registerAgentGuideRoute(app, prefix, ctx);
registerIngestRoute(app, prefix, ctx);
registerQueryRoute(app, prefix, ctx);
registerSummaryRoute(app, prefix, ctx);
registerSyncRoute(app, prefix, ctx);
registerChangesRoute(app, prefix, ctx);
registerNoteReadRoute(app, prefix, ctx);
registerNoteBlockRoutes(app, prefix, ctx);
registerNoteWriteRoutes(app, prefix, ctx);
registerNoteLockRoutes(app, prefix, ctx);
registerNoteDeleteRoutes(app, prefix, ctx);
registerGraphRoutes(app, prefix, ctx);
registerEventStreamRoutes(app, prefix, ctx);
registerGraphNodeRoute(app, prefix, ctx);
registerAgentStatsRoute(app, prefix, ctx);
registerImportRoute(app, prefix, ctx);
registerExportRoute(app, prefix, ctx);
registerJsonExportRoutes(app, prefix, ctx);
registerInsightRoute(app, prefix, ctx);
registerMcpRoute(app, prefix, ctx);
registerInboxRoutes(app, prefix, ctx);
registerPushRoutes(app, prefix, ctx);
registerPublicBlogRoutes(app, prefix, ctx);
if (prefix === "/api/v1") registerLegalRoutes(app);
}