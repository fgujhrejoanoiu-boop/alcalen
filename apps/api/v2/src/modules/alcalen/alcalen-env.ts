import { env as runtimeEnv } from "node:process";
import { z } from "zod";

const alcalenEnvSchema = z.object({
  ALCALEN_SIGNING_SECRET: z
    .string()
    .refine((value) => value.trim().length >= 32, "ALCALEN_SIGNING_SECRET must be at least 32 characters"),
  CALENDSO_ENCRYPTION_KEY: z
    .string()
    .min(32, "CALENDSO_ENCRYPTION_KEY must be at least 32 characters")
    .optional(),
  ALCALEN_DEFAULT_RATE_LIMIT_RPM: z.coerce.number().int().min(10).max(10000).default(120),
  ALCALEN_CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(50).default(5),
  ALCALEN_CIRCUIT_WINDOW_MS: z.coerce.number().int().min(1000).max(300000).default(30000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
});

type AlcalenEnvConfig = z.infer<typeof alcalenEnvSchema>;

class AlcalenEnvError extends Error {
  readonly code = "ALCALEN_ENV_INVALID";

  constructor(message: string) {
    super(message);
    this.name = "AlcalenEnvError";
  }
}

/**
 * Validates and loads Alcalen runtime environment configuration.
 * Fails closed when signing secrets are absent or weak; never falls back to hardcoded secrets.
 */
function loadAlcalenEnv(source: Record<string, string | undefined>): AlcalenEnvConfig {
  if (source.ALCALEN_SIGNING_SECRET && source.ALCALEN_SIGNING_SECRET === source.CALENDSO_ENCRYPTION_KEY) {
    throw new AlcalenEnvError("Use a dedicated signing key separate from CALENDSO_ENCRYPTION_KEY");
  }
  const parsed = alcalenEnvSchema.safeParse({
    ALCALEN_SIGNING_SECRET: source.ALCALEN_SIGNING_SECRET,
    CALENDSO_ENCRYPTION_KEY: source.CALENDSO_ENCRYPTION_KEY,
    ALCALEN_DEFAULT_RATE_LIMIT_RPM: source.ALCALEN_DEFAULT_RATE_LIMIT_RPM,
    ALCALEN_CIRCUIT_FAILURE_THRESHOLD: source.ALCALEN_CIRCUIT_FAILURE_THRESHOLD,
    ALCALEN_CIRCUIT_WINDOW_MS: source.ALCALEN_CIRCUIT_WINDOW_MS,
    NODE_ENV: source.NODE_ENV,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new AlcalenEnvError(`Invalid Alcalen environment configuration: ${issues}`);
  }

  return parsed.data;
}

export { AlcalenEnvError, alcalenEnvSchema, loadAlcalenEnv };
export type { AlcalenEnvConfig };

export { runtimeEnv };
