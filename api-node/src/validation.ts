import { KINDS, METHODS, type MovementKind, type NewMovementInput, type OpenDayInput, type PaymentMethod } from './caja.js';
import { ValidationError } from './errors.js';

/**
 * Validación de entrada en la API. La base vuelve a validar (doble
 * defensa), pero aquí respondemos rápido y con mensajes claros sin
 * gastar un viaje a Oracle.
 */

type Body = Record<string, unknown>;

function asBody(value: unknown): Body {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('El cuerpo debe ser un objeto JSON.');
  }
  return value as Body;
}

function requiredText(body: Body, field: string, maxLength: number): string {
  const value = body[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError(`El campo "${field}" es obligatorio.`);
  }
  if (value.length > maxLength) {
    throw new ValidationError(`El campo "${field}" admite como máximo ${maxLength} caracteres.`);
  }
  return value.trim();
}

function nonNegativeInteger(body: Body, field: string): number {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`El campo "${field}" debe ser un entero mayor o igual a 0 (en céntimos).`);
  }
  return value;
}

export function parseId(raw: string | undefined, field = 'id'): number {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new ValidationError(`El ${field} debe ser un número entero positivo.`);
  }
  return id;
}

export function parseOpenDay(raw: unknown): OpenDayInput {
  const body = asBody(raw);
  const businessDate = requiredText(body, 'businessDate', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate) || Number.isNaN(Date.parse(businessDate))) {
    throw new ValidationError('El campo "businessDate" debe tener el formato AAAA-MM-DD.');
  }
  return {
    institutionId: parseId(String(body.institutionId), 'institutionId'),
    businessDate,
    openingCents: nonNegativeInteger(body, 'openingCents'),
    user: requiredText(body, 'user', 60),
  };
}

export function parseMovement(raw: unknown): NewMovementInput {
  const body = asBody(raw);
  const kind = requiredText(body, 'kind', 10).toUpperCase();
  const method = requiredText(body, 'method', 10).toUpperCase();
  if (!KINDS.includes(kind as MovementKind)) {
    throw new ValidationError(`"kind" debe ser uno de: ${KINDS.join(', ')}.`);
  }
  if (!METHODS.includes(method as PaymentMethod)) {
    throw new ValidationError(`"method" debe ser uno de: ${METHODS.join(', ')}.`);
  }
  const amountCents = nonNegativeInteger(body, 'amountCents');
  if (amountCents === 0) {
    throw new ValidationError('El monto debe ser mayor que cero.');
  }
  return {
    kind: kind as MovementKind,
    method: method as PaymentMethod,
    amountCents,
    concept: requiredText(body, 'concept', 200),
    user: requiredText(body, 'user', 60),
  };
}

export function parseClose(raw: unknown): { countedCents: number; user: string } {
  const body = asBody(raw);
  return { countedCents: nonNegativeInteger(body, 'countedCents'), user: requiredText(body, 'user', 60) };
}

export function parseVoid(raw: unknown): { reason: string; user: string } {
  const body = asBody(raw);
  return { reason: requiredText(body, 'reason', 400), user: requiredText(body, 'user', 60) };
}
