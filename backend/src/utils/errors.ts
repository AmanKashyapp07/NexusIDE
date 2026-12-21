import type { Request, Response, NextFunction } from 'express';

export class AppError extends Error {
   public readonly statusCode: number;
   public readonly code: string;

   constructor(statusCode: number, message: string, code = 'APP_ERROR') {
      super(message);
      this.name = new.target.name;
      this.statusCode = statusCode;
      this.code = code;
   }
}

export class BadRequestError extends AppError {
   constructor(message: string, code = 'BAD_REQUEST') {
      super(400, message, code);
   }
}

export class UnauthorizedError extends AppError {
   constructor(message = 'Authentication required', code = 'UNAUTHORIZED') {
      super(401, message, code);
   }
}

export class ForbiddenError extends AppError {
   constructor(message = 'Access denied', code = 'FORBIDDEN') {
      super(403, message, code);
   }
}

export class NotFoundError extends AppError {
   constructor(message = 'Resource not found', code = 'NOT_FOUND') {
      super(404, message, code);
   }
}

export class ConflictError extends AppError {
   constructor(message: string, code = 'CONFLICT') {
      super(409, message, code);
   }
}

export class CapacityError extends AppError {
   constructor(message: string, code = 'SERVICE_AT_CAPACITY') {
      super(503, message, code);
   }
}

/**
 * Wraps an async Express route handler and forwards rejected promises to `errorHandler`.
 */
export function asyncHandler<Req extends Request = Request>(
   fn: (req: Req, res: Response, next: NextFunction) => Promise<unknown>
) {
   return (req: Req, res: Response, next: NextFunction): void => {
      Promise.resolve(fn(req, res, next)).catch(next);
   };
}
