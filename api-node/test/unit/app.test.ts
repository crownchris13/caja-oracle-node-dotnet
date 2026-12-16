import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { CajaRepository, CloseDayResult, Movement, NewMovementInput, OpenDayInput } from '../../src/caja.js';

/** Error con la misma forma que los de node-oracledb. */
function oracleError(errorNum: number, text: string): Error {
  return Object.assign(new Error(`ORA-${errorNum}: ${text}\nORA-06512: at "CAJA.PKG_CAJA", line 80`), { errorNum });
}

/** Repositorio falso: imita las reglas de pkg_caja en memoria. */
class FakeRepository implements CajaRepository {
  days = new Map<number, { input: OpenDayInput; state: 'OPEN' | 'CLOSED' }>();
  movements: Array<Movement & { cashDayId: number }> = [];

  async openDay(input: OpenDayInput): Promise<number> {
    const duplicate = [...this.days.values()].some(
      (day) => day.input.institutionId === input.institutionId && day.input.businessDate === input.businessDate,
    );
    if (duplicate) {
      throw oracleError(20001, 'Ya existe una caja para esa fecha.');
    }
    const id = this.days.size + 1;
    this.days.set(id, { input, state: 'OPEN' });
    return id;
  }

  async addMovement(cashDayId: number, input: NewMovementInput): Promise<number> {
    const day = this.days.get(cashDayId);
    if (!day) {
      throw oracleError(20003, `La caja ${cashDayId} no existe.`);
    }
    if (day.state === 'CLOSED') {
      throw oracleError(20004, `La caja ${cashDayId} está cerrada.`);
    }
    const id = this.movements.length + 1;
    this.movements.push({
      id, cashDayId, kind: input.kind, method: input.method, amountCents: input.amountCents,
      concept: input.concept, state: 'CONFIRMED', registeredBy: input.user,
      registeredAt: new Date(0).toISOString(), voidReason: null,
    });
    return id;
  }

  async voidMovement(): Promise<void> {}

  async closeDay(cashDayId: number, countedCents: number): Promise<CloseDayResult> {
    const day = this.days.get(cashDayId)!;
    day.state = 'CLOSED';
    const cash = this.movements
      .filter((m) => m.cashDayId === cashDayId && m.method === 'CASH')
      .reduce((total, m) => total + (m.kind === 'INCOME' ? m.amountCents : -m.amountCents), day.input.openingCents);
    return { expectedCents: cash, differenceCents: countedCents - cash };
  }

  async listMovements(cashDayId: number): Promise<Movement[]> {
    return this.movements.filter((m) => m.cashDayId === cashDayId);
  }

  async listDays() {
    return [];
  }
}

describe('API de caja', () => {
  let repository: FakeRepository;
  let app: ReturnType<typeof createApp>;
  const openBody = { institutionId: 1, businessDate: '2026-12-16', openingCents: 10000, user: 'cajera' };

  beforeEach(() => {
    repository = new FakeRepository();
    app = createApp(repository);
  });

  it('abre la caja y devuelve 201 con el id', async () => {
    const response = await request(app).post('/api/cajas').send(openBody);

    expect(response.status).toBe(201);
    expect(response.body).toEqual({ id: 1 });
    expect(response.headers.location).toBe('/api/cajas/1');
  });

  it('responde 409 con mensaje limpio cuando Oracle dice que la caja ya existe', async () => {
    await request(app).post('/api/cajas').send(openBody);
    const response = await request(app).post('/api/cajas').send(openBody);

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('Ya existe una caja para esa fecha.');
  });

  it('rechaza con 422 un monto de apertura negativo sin llamar a la base', async () => {
    const response = await request(app).post('/api/cajas').send({ ...openBody, openingCents: -5 });

    expect(response.status).toBe(422);
    expect(repository.days.size).toBe(0);
  });

  it('rechaza una fecha con formato distinto de AAAA-MM-DD', async () => {
    const response = await request(app).post('/api/cajas').send({ ...openBody, businessDate: '16/12/2026' });

    expect(response.status).toBe(422);
  });

  it('registra un movimiento y normaliza tipo y medio a mayúsculas', async () => {
    await request(app).post('/api/cajas').send(openBody);
    const response = await request(app)
      .post('/api/cajas/1/movimientos')
      .send({ kind: 'income', method: 'cash', amountCents: 25000, concept: 'Pensión de marzo', user: 'cajera' });

    expect(response.status).toBe(201);
    expect(repository.movements[0]).toMatchObject({ kind: 'INCOME', method: 'CASH' });
  });

  it('rechaza un medio de pago desconocido', async () => {
    const response = await request(app)
      .post('/api/cajas/1/movimientos')
      .send({ kind: 'INCOME', method: 'BITCOIN', amountCents: 100, concept: 'x', user: 'cajera' });

    expect(response.status).toBe(422);
    expect(response.body.error).toContain('method');
  });

  it('responde 404 al registrar en una caja que no existe', async () => {
    const response = await request(app)
      .post('/api/cajas/99/movimientos')
      .send({ kind: 'INCOME', method: 'CASH', amountCents: 100, concept: 'x', user: 'cajera' });

    expect(response.status).toBe(404);
  });

  it('cierra la caja y responde 409 si se intenta registrar después', async () => {
    await request(app).post('/api/cajas').send(openBody);
    await request(app)
      .post('/api/cajas/1/movimientos')
      .send({ kind: 'INCOME', method: 'CASH', amountCents: 5000, concept: 'Pensión', user: 'cajera' });

    const close = await request(app).post('/api/cajas/1/cierre').send({ countedCents: 14000, user: 'cajera' });
    expect(close.status).toBe(200);
    expect(close.body).toEqual({ expectedCents: 15000, differenceCents: -1000 });

    const late = await request(app)
      .post('/api/cajas/1/movimientos')
      .send({ kind: 'INCOME', method: 'CASH', amountCents: 100, concept: 'Tarde', user: 'cajera' });
    expect(late.status).toBe(409);
  });

  it('responde 400 si el JSON está mal formado', async () => {
    const response = await request(app).post('/api/cajas').set('Content-Type', 'application/json').send('{"mal"');

    expect(response.status).toBe(400);
  });

  it('oculta los errores inesperados detrás de un 500 genérico', async () => {
    repository.listMovements = async () => {
      throw new Error('ORA-12541: Cannot connect. No listener at host localhost port 1521.');
    };
    const response = await request(app).get('/api/cajas/1/movimientos');

    expect(response.status).toBe(500);
    expect(response.body.error).not.toContain('ORA-');
  });
});
