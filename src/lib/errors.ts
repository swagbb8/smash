/**
 * An error whose message was written for the customer and may be shown as-is.
 * Any other error (database, Stripe, configuration) is logged by name only and answered with a generic message.
 */
export class CustomerFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CustomerFacingError";
  }
}
