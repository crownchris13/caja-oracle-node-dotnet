import { describe, expect, it } from 'vitest';
import { solesACentimos, transformar, type FilaOrigen } from '../src/transformar.js';

const base: FilaOrigen = {
  id: 7,
  code: '  con-00007 ',
  name: 'Pensión   escolar nº 7',
  kind: 'ingreso',
  amount_soles: '101.17',
  active: 1,
  updated_at: null,
};

describe('transformar', () => {
  it('limpia el código, normaliza el tipo y pasa soles a céntimos', () => {
    expect(transformar(base)).toEqual({
      ok: true,
      fila: {
        legacyId: 7,
        code: 'CON-00007',
        name: 'Pensión escolar nº 7',
        kind: 'INCOME',
        amountCents: 10117,
        active: 'S',
        updatedAt: null,
      },
    });
  });

  it('convierte EGRESO a EXPENSE y active 0 a N', () => {
    const resultado = transformar({ ...base, kind: 'EGRESO', active: 0 });

    expect(resultado.ok && resultado.fila.kind).toBe('EXPENSE');
    expect(resultado.ok && resultado.fila.active).toBe('N');
  });

  it('respeta los montos nulos', () => {
    const resultado = transformar({ ...base, amount_soles: null });

    expect(resultado.ok && resultado.fila.amountCents).toBeNull();
  });

  it('rechaza con motivo un tipo desconocido en vez de inventar un valor', () => {
    expect(transformar({ ...base, kind: 'otro' })).toEqual({
      ok: false,
      legacyId: 7,
      motivo: 'Tipo desconocido: "otro"',
    });
  });

  it('rechaza un nombre vacío', () => {
    expect(transformar({ ...base, name: '   ' }).ok).toBe(false);
  });
});

describe('solesACentimos', () => {
  it.each([
    ['12.5', 1250],
    ['12.50', 1250],
    ['0.10', 10],
    ['899', 89900],
  ])('convierte %s en %i sin errores de redondeo', (soles, centimos) => {
    expect(solesACentimos(soles)).toBe(centimos);
  });

  it('lanza error con un monto mal formado', () => {
    expect(() => solesACentimos('12,50')).toThrow('Monto inválido');
  });
});
