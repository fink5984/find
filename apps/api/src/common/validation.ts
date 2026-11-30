import { ValidationPipe, type ValidationError } from "@nestjs/common";
import { validationFailed } from "./errors.js";

/** Flattens nested class-validator errors into `{ field, issue }` pairs. */
export function flattenValidationErrors(errors: ValidationError[], parent = ""): { field: string; issue: string }[] {
  const out: { field: string; issue: string }[] = [];
  for (const error of errors) {
    const field = parent ? `${parent}.${error.property}` : error.property;
    for (const issue of Object.values(error.constraints ?? {})) {
      out.push({ field, issue });
    }
    if (error.children?.length) out.push(...flattenValidationErrors(error.children, field));
  }
  return out;
}

/**
 * Global validation: transforms query strings to typed DTOs, strips nothing silently —
 * unknown parameters are rejected so typos surface as 400s instead of being ignored.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    stopAtFirstError: false,
    validationError: { target: false, value: false },
    exceptionFactory: (errors) => validationFailed(flattenValidationErrors(errors)),
  });
}
