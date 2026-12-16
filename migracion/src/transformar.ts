/**
 * Transformación de una fila de MySQL (origen) a Oracle (destino).
 * Es una función PURA: no toca bases de datos, así se prueba fácil.
 * En un proyecto de migración real, estas reglas se acuerdan con el
 * usuario de negocio y se documentan ("mapeo de datos").
 */

export interface FilaOrigen {
  id: number;
  code: string;
  name: string;
  kind: string;
  amount_soles: string | null; // mysql2 devuelve DECIMAL como texto para no perder precisión
  active: number;
  updated_at: Date | null;
}

export interface FilaDestino {
  legacyId: number;
  code: string;
  name: string;
  kind: 'INCOME' | 'EXPENSE';
  amountCents: number | null;
  active: 'S' | 'N';
  updatedAt: Date | null;
}

export type Resultado = { ok: true; fila: FilaDestino } | { ok: false; legacyId: number; motivo: string };

const KIND_MAP: Record<string, FilaDestino['kind']> = {
  INGRESO: 'INCOME',
  EGRESO: 'EXPENSE',
};

export function transformar(origen: FilaOrigen): Resultado {
  const code = origen.code.trim().toUpperCase();
  const name = origen.name.trim().replace(/\s+/g, ' ');
  const kind = KIND_MAP[origen.kind.trim().toUpperCase()];

  if (code === '' || code.length > 20) {
    return { ok: false, legacyId: origen.id, motivo: `Código inválido: "${origen.code}"` };
  }
  if (name === '') {
    return { ok: false, legacyId: origen.id, motivo: 'Nombre vacío' };
  }
  if (!kind) {
    return { ok: false, legacyId: origen.id, motivo: `Tipo desconocido: "${origen.kind}"` };
  }

  return {
    ok: true,
    fila: {
      legacyId: origen.id,
      code,
      name,
      kind,
      amountCents: origen.amount_soles === null ? null : solesACentimos(origen.amount_soles),
      active: origen.active === 1 ? 'S' : 'N',
      updatedAt: origen.updated_at,
    },
  };
}

/**
 * "12.50" → 1250 sin pasar por número decimal de JavaScript:
 * 0.1 + 0.2 = 0.30000000000000004 en JS, así que con dinero se trabaja
 * en texto o en enteros.
 */
export function solesACentimos(soles: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(soles.trim());
  if (!match) {
    throw new Error(`Monto inválido: "${soles}"`);
  }
  const [, enteros, decimales = ''] = match;
  return Number(enteros) * 100 + Number(decimales.padEnd(2, '0'));
}
