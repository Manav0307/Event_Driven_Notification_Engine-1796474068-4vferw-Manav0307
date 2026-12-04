export interface ValidationFieldError {
  field: string;
  error: string;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly category: 'validation' | 'transient' | 'permanent';
  public readonly details?: ValidationFieldError[];

  constructor(
    message: string,
    statusCode: number,
    code: string,
    category: 'validation' | 'transient' | 'permanent' = 'permanent',
    details?: ValidationFieldError[],
  ) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.category = category;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details: ValidationFieldError[]) {
    super(message, 422, 'VALIDATION_FAILED', 'validation', details);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(message, 404, 'NOT_FOUND', 'permanent');
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, 'CONFLICT', 'permanent');
  }
}

export class TransientError extends AppError {
  constructor(message: string, code = 'TRANSIENT_FAILURE') {
    super(message, 503, code, 'transient');
  }
}
