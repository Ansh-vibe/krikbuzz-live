import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3000),
  JWT_SECRET: z.string().min(16).default('dev-only-secret-change-me-please-32ch'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  ADMIN_EMAIL: z.string().email().default('admin@krikbuzz.live'),
  ADMIN_PASSWORD: z.string().min(8).default('Admin@12345'),
  FAN_EMAIL: z.string().email().default('fan@krikbuzz.live'),
  FAN_PASSWORD: z.string().min(8).default('Fan@12345'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash-lite'),
  GROQ_API_KEY: z.string().optional().default(''),
  GROQ_MODEL: z.string().default('llama-3.1-8b-instant'),
  SIMULATOR_ENABLED: z.string().default('true'),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(200).default(2500),
  CORS_ORIGINS: z.string().optional().default(''),
  NODE_ENV: z.string().optional().default('development'),
});

export const env = schema.parse(process.env);
export const simulatorEnabled = env.SIMULATOR_ENABLED !== 'false';
export const hasLlm = Boolean(env.GEMINI_API_KEY || env.GROQ_API_KEY);
