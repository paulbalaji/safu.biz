import { z } from "zod";

export const SUPPORTED_SAFE_VERSIONS = ["1.3.0", "1.4.0", "1.4.1", "1.5.0"] as const;
export const safeVersionSchema = z.enum(SUPPORTED_SAFE_VERSIONS);
export type SafeVersion = z.infer<typeof safeVersionSchema>;
