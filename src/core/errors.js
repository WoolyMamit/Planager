/** An error caused by bad input. Safe to show to the user (or to Claude). */
export class UserError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'UserError';
    if (details !== undefined) this.details = details;
  }
}

export class NotFoundError extends UserError {
  constructor(what, id) {
    super(`${what} ${id} not found`);
    this.name = 'NotFoundError';
  }
}
