/**
 * Interpret source/master-data IDs without converting an absent relationship
 * into zero. HacknPlan export backlog rows use null internally; zero is only an
 * API-boundary representation and must remain distinguishable here.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function integerIdOrNull(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
