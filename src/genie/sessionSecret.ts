/**
 * Secret behind the encryption of Genie session tokens at rest. The development fallback is
 * public (it is in this file), so production refuses to run without a real one.
 */
export function sessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.GENIE_SESSION_SECRET?.trim();
  if (env.NODE_ENV === "production" && (!secret || secret.length < 32))
    throw new Error("Set GENIE_SESSION_SECRET to a random value of at least 32 characters (for example: openssl rand -hex 32).");
  return secret || "twiggy-dev-only-session-secret-change-in-production";
}
