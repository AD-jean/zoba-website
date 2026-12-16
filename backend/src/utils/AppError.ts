export class AppError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** Refus d'un fournisseur e-mail : garde sa raison pour les journaux et l'espace admin. */
export class MailError extends AppError {
  constructor(
    statusCode: number,
    message: string,
    readonly code: string,
    readonly detail: string
  ) {
    super(statusCode, message);
  }
}
