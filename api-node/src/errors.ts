/**
 * Traduce los errores de la base a respuestas HTTP.
 *
 * El paquete pkg_caja lanza RAISE_APPLICATION_ERROR(-20001..-20006).
 * node-oracledb los entrega como un Error con errorNum = 20001, etc.
 * (sin signo) y message = "ORA-20001: Ya existe una caja ...".
 */

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export interface HttpError {
  status: number;
  message: string;
}

/** Código de Oracle → código HTTP. */
const ORACLE_TO_HTTP: Record<number, number> = {
  20001: 409, // caja duplicada para esa fecha  → Conflict
  20002: 409, // otra caja abierta              → Conflict
  20003: 404, // caja no existe                 → Not Found
  20004: 409, // caja cerrada                   → Conflict
  20005: 422, // dato inválido                  → Unprocessable
  20006: 404, // movimiento no existe           → Not Found
  20010: 409, // intento de borrar movimiento   → Conflict
};

export function toHttpError(error: unknown): HttpError {
  if (error instanceof ValidationError) {
    return { status: 422, message: error.message };
  }

  const errorNum = (error as { errorNum?: number }).errorNum;
  if (typeof errorNum === 'number' && ORACLE_TO_HTTP[errorNum]) {
    return { status: ORACLE_TO_HTTP[errorNum], message: cleanOracleMessage(String((error as Error).message)) };
  }

  // Cualquier otro error (base caída, bug) no se muestra al cliente:
  // podría filtrar detalles internos. Se registra en el servidor.
  console.error(error);
  return { status: 500, message: 'Error interno. Revise los registros del servidor.' };
}

/** "ORA-20001: Ya existe...\nORA-06512: at ..." → "Ya existe..." */
export function cleanOracleMessage(message: string): string {
  const firstLine = message.split('\n')[0] ?? message;
  return firstLine.replace(/^ORA-\d{5}:\s*/, '').trim();
}
