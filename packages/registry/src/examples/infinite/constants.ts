/**
 * The example's value sets, in a module with no React in it: the table
 * schema reads them, and so can a seed script running under Node.
 */
export const LEVELS = ["error", "warning", "info"] as const;
export const METHODS = ["GET", "POST", "PUT", "DELETE"] as const;
export const REGIONS = ["ams", "fra", "iad", "syd"] as const;
export const STATUS_CODES = [200, 201, 400, 404, 500];
