/** Fork-owned settings only. Provider-specific variables retain their own names. */
type RuntimeSetting = "CREDITS_BALANCE" | "INFERENCE_TASK_TYPE" | "RPC_URL";

/** Look up each setting at use time. An empty string is unset; "0" is a value. */
export function runtimeEnv(setting: RuntimeSetting): string | undefined {
  return process.env[`AFTERZERO_${setting}`] || process.env[`AUTOMATON_${setting}`] || undefined;
}
