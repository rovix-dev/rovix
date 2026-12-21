/** An error that is safe and useful to show the caller. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public detail?: Record<string, unknown>) { super(message); }
}
export const notFound = (what: string) => new ApiError(404, 'not_found', `${what} was not found.`);
