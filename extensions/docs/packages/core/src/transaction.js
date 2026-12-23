import { KosajiError, invariant } from "./errors.js";

const TRANSITIONS = {
  idle: ["preparing"],
  preparing: ["awaiting_extension", "failed", "cancelled"],
  awaiting_extension: ["committing", "failed", "cancelled"],
  committing: ["completed", "failed"],
  completed: [],
  failed: [],
  cancelled: [],
};

export class CitationTransaction {
  constructor(id) {
    this.id = id;
    this.state = "idle";
  }

  transition(next) {
    invariant(TRANSITIONS[this.state].includes(next), "INVALID_TRANSACTION_STATE", `Cannot transition from ${this.state} to ${next}.`);
    this.state = next;
    return this.state;
  }

  async run(operation, cancellation) {
    this.transition("preparing");
    try {
      const prepared = await operation.prepare();
      if (cancellation?.aborted) {
        this.transition("cancelled");
        throw new KosajiError("CANCELLED", "Citation operation was cancelled.");
      }
      await operation.beforeExecute?.(prepared);
      this.transition("awaiting_extension");
      const result = await operation.execute(prepared);
      this.transition("committing");
      await operation.commit?.(result);
      this.transition("completed");
      return result;
    } catch (error) {
      if (!["cancelled", "completed", "failed"].includes(this.state)) this.transition("failed");
      try {
        await operation.release?.();
      } catch {
        // Preserve the operation failure; cleanup errors must not replace its cause.
      }
      throw error;
    }
  }
}
