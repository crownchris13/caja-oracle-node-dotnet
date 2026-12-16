/**
 * Tipos del dominio y el "contrato" del repositorio.
 *
 * La API (app.ts) no sabe nada de Oracle: solo conoce esta interfaz.
 * Así las pruebas usan un repositorio falso en memoria y la versión real
 * (oracleCajaRepository.ts) llama al paquete PL/SQL. Esto se llama
 * "inversión de dependencias" y es lo que permite probar sin base.
 */

export const KINDS = ['INCOME', 'EXPENSE'] as const;
export const METHODS = ['CASH', 'YAPE', 'PLIN', 'CARD', 'TRANSFER'] as const;

export type MovementKind = (typeof KINDS)[number];
export type PaymentMethod = (typeof METHODS)[number];

export interface OpenDayInput {
  institutionId: number;
  businessDate: string; // AAAA-MM-DD
  openingCents: number;
  user: string;
}

export interface NewMovementInput {
  kind: MovementKind;
  method: PaymentMethod;
  amountCents: number;
  concept: string;
  user: string;
}

export interface CloseDayResult {
  expectedCents: number;
  differenceCents: number;
}

export interface CashDay {
  id: number;
  institutionId: number;
  businessDate: string;
  state: 'OPEN' | 'CLOSED';
  openingCents: number;
  openedBy: string;
  countedCents: number | null;
  expectedCents: number | null;
}

export interface Movement {
  id: number;
  kind: MovementKind;
  method: PaymentMethod;
  amountCents: number;
  concept: string;
  state: 'CONFIRMED' | 'VOIDED';
  registeredBy: string;
  registeredAt: string;
  voidReason: string | null;
}

export interface CajaRepository {
  openDay(input: OpenDayInput): Promise<number>;
  addMovement(cashDayId: number, input: NewMovementInput): Promise<number>;
  voidMovement(movementId: number, reason: string, user: string): Promise<void>;
  closeDay(cashDayId: number, countedCents: number, user: string): Promise<CloseDayResult>;
  listMovements(cashDayId: number): Promise<Movement[]>;
  listDays(institutionId: number, limit: number): Promise<CashDay[]>;
}
