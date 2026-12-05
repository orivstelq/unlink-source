import "server-only";
import { betterAuth } from "better-auth/minimal";
import { prismaAdapter } from "@better-auth/prisma-adapter";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { after } from "next/server";
import { authSettings } from "../../lib/auth-policy";
import { getAuthDatabase } from "../db/clients";
import { sendAuthenticationEmail } from "./mail";
import { authCookieOptions } from "./session-cookies";
import { consumeAuthLimit, proxyRateLimitRules } from "./rate-limit";

async function createAuth() {
  const settings = authSettings(process.env);
  const database = await getAuthDatabase(settings.target);
  return betterAuth({
    appName: "Unlink",
    baseURL: settings.origin,
    basePath: "/api/auth",
    secret: settings.secret,
    database: prismaAdapter(database, { provider: "postgresql", transaction: true }),
    user: { modelName: "Account", deleteUser: { enabled: false } },
    account: { modelName: "AuthCredential", accountLinking: { enabled: false } },
    session: {
      modelName: "AuthSession",
      expiresIn: 60 * 60 * 24 * 7,
      // Absolute expiry needs no cookie-refresh side effects in Server Components.
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
    },
    verification: { modelName: "AuthVerificationToken", storeIdentifier: "hashed", storeInDatabase: true },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      requireEmailVerification: true,
      autoSignIn: false,
      resetPasswordTokenExpiresIn: 3600,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => sendAuthenticationEmail("reset", user.email, token),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: false,
      expiresIn: 3600,
      sendVerificationEmail: async ({ user, token }) => sendAuthenticationEmail("verification", user.email, token),
    },
    rateLimit: {
      enabled: Boolean(settings.ipHeader),
      storage: "database",
      modelName: "AuthRateLimit",
      window: 60,
      max: 60,
      customRules: proxyRateLimitRules(settings.ipHeader),
    },
    advanced: {
      database: { generateId: "uuid" },
      ipAddress: { ipAddressHeaders: settings.ipHeader ? [settings.ipHeader] : [] },
      ...authCookieOptions(settings.production),
      backgroundTasks: {
        handler: (promise) => after(async () => {
          try { await promise; }
          catch { console.error("Authentication email delivery failed"); }
        }),
      },
    },
    hooks: { before: createAuthMiddleware(async (ctx) => {
      const path = ctx.path.slice(1);
      const input = path === "verify-email" ? ctx.query : ctx.body;
      if (!await consumeAuthLimit(database, settings.secret, path, input ?? {})) {
        throw new APIError("TOO_MANY_REQUESTS", { message: "Too many attempts. Please wait before trying again." });
      }
      if (ctx.path === "/sign-up/email" && typeof ctx.body?.email === "string") {
        const [result] = await database.$queryRaw<{ allowed: boolean }[]>`SELECT identity.email_available(${ctx.body.email}::text) AS allowed`;
        if (!result.allowed) throw new APIError("BAD_REQUEST", { message: "This account cannot be registered right now." });
      }
    }) },
    databaseHooks: {
      session: { create: { before: async (session) => ({ data: { ...session, ipAddress: null, userAgent: null } }) } },
    },
    trustedOrigins: [settings.origin],
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
}

let instance: ReturnType<typeof createAuth> | undefined;
export function getAuth() {
  authSettings(process.env); // Reject missing configuration; valid setting changes require a process restart.
  return instance ??= createAuth().catch((error: unknown) => { instance = undefined; throw error; });
}
