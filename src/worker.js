import { onRequest as adminThumbnails } from "../cloud-functions/api/admin/thumbnails.js";
import { onRequest as adminUsage } from "../cloud-functions/api/admin/usage.js";
import { onRequest as authCallback } from "../cloud-functions/api/auth/callback.js";
import { onRequest as authLogin } from "../cloud-functions/api/auth/login.js";
import { onRequest as authLogout } from "../cloud-functions/api/auth/logout.js";
import { onRequest as authMe } from "../cloud-functions/api/auth/me.js";
import { onRequest as uploadFinalize } from "../cloud-functions/api/upload/finalize.js";
import { onRequest as uploadToken } from "../cloud-functions/api/upload/token.js";
import { onRequest as apiDelete } from "../cloud-functions/api/delete.js";
import { onRequest as apiHealth } from "../cloud-functions/api/health.js";
import { onRequest as apiHistory } from "../cloud-functions/api/history.js";
import { onRequest as apiLinks } from "../cloud-functions/api/links.js";
import { onRequest as apiQuota } from "../cloud-functions/api/quota.js";
import { onRequest as apiSettings } from "../cloud-functions/api/settings.js";
import { onRequest as apiUpload } from "../cloud-functions/api/upload.js";

const ROUTES = {
  "/api/admin/thumbnails": adminThumbnails,
  "/api/admin/usage": adminUsage,
  "/api/auth/callback": authCallback,
  "/api/auth/login": authLogin,
  "/api/auth/logout": authLogout,
  "/api/auth/me": authMe,
  "/api/upload/finalize": uploadFinalize,
  "/api/upload/token": uploadToken,
  "/api/delete": apiDelete,
  "/api/health": apiHealth,
  "/api/history": apiHistory,
  "/api/links": apiLinks,
  "/api/quota": apiQuota,
  "/api/settings": apiSettings,
  "/api/upload": apiUpload,
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const handler = ROUTES[url.pathname];
    if (handler) {
      return handler({ request, env, ctx });
    }
    return env.ASSETS.fetch(request);
  },
};
