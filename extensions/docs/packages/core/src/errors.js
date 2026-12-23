export class KosajiError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [details] */
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "KosajiError";
    this.code = code;
    this.details = details;
  }
}

/** @param {unknown} condition @param {string} code @param {string} message @param {unknown} [details] @returns {asserts condition} */
export function invariant(condition, code, message, details = undefined) {
  if (!condition) {
    throw new KosajiError(code, message, details);
  }
}

export function publicError(error) {
  if (error instanceof KosajiError) {
    return { code: error.code, message: error.message };
  }
  return { code: "INTERNAL_ERROR", message: "The operation failed." };
}
