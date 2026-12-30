/** An error whose message is meant for the person who asked. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** The field in the form that it is about. */
    public field?: string,
  ) {
    super(message);
  }
}
