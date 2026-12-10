import dotenv from "dotenv";

dotenv.config();

export const env = {
  PORT: Number(process.env.PORT || 8000),
  NODE_ENV: process.env.NODE_ENV || "development",
  MONGODB_URI: process.env.MONGODB_URI || "",
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",
  GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  GEMINI_FALLBACK_MODEL: process.env.GEMINI_FALLBACK_MODEL || "gemini-3.8-flash",
  LLM_TIMEOUT_MS: Number(process.env.LLM_TIMEOUT_MS || 3500),
  LLM_MAX_RETRIES: Number(process.env.LLM_MAX_RETRIES || 2),
  LLM_RETRY_DELAY_MS: Number(process.env.LLM_RETRY_DELAY_MS || 150),
  LLM_TEMPERATURE: Number(process.env.LLM_TEMPERATURE ?? 0),
};
