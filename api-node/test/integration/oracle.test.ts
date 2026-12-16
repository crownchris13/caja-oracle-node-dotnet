import oracledb from 'oracledb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { OracleCajaRepository } from '../../src/oracleCajaRepository.js';

/**
 * Prueba de integración: recorre el flujo completo contra Oracle real.
 * Necesita las variables de .env (ORACLE_USER, ORACLE_PASSWORD,
 * ORACLE_CONNECT_STRING). Ejecutar con:
 *     npm run test:integracion
 * Usa la institución 900 y una fecha al azar del año 2099, así no choca
 * con los datos de prueba ni con corridas anteriores.
 */
const hasOracle = Boolean(process.env.ORACLE_PASSWORD);

describe.skipIf(!hasOracle)('Flujo completo contra Oracle', () => {
  let pool: oracledb.Pool;
  let app: ReturnType<typeof createApp>;
  const day = new Date(Date.UTC(2099, 0, 1) + Math.floor(Math.random() * 360) * 86_400_000);
  const businessDate = day.toISOString().slice(0, 10);

  beforeAll(async () => {
    pool = await oracledb.createPool({
      user: process.env.ORACLE_USER,
      password: process.env.ORACLE_PASSWORD,
      connectString: process.env.ORACLE_CONNECT_STRING,
    });
    app = createApp(new OracleCajaRepository(pool));

    // Si quedó abierta una caja de la institución 900 de una corrida
    // fallida, la cerramos para que la regla "una abierta" no estorbe.
    const connection = await pool.getConnection();
    const open = await connection.execute<[number]>(
      `SELECT id FROM cash_days WHERE institution_id = 900 AND state = 'OPEN'`,
    );
    for (const [id] of open.rows ?? []) {
      await request(app).post(`/api/cajas/${id}/cierre`).send({ countedCents: 0, user: 'prueba' });
    }
    await connection.close();
  });

  afterAll(async () => {
    await pool?.close(0);
  });

  it('abre, registra, anula, lista y cierra', async () => {
    const opened = await request(app)
      .post('/api/cajas')
      .send({ institutionId: 900, businessDate, openingCents: 10000, user: 'prueba' });
    expect(opened.status).toBe(201);
    const cashDayId = opened.body.id as number;

    const duplicate = await request(app)
      .post('/api/cajas')
      .send({ institutionId: 900, businessDate, openingCents: 0, user: 'prueba' });
    expect(duplicate.status).toBe(409);

    const cobro = await request(app)
      .post(`/api/cajas/${cashDayId}/movimientos`)
      .send({ kind: 'INCOME', method: 'CASH', amountCents: 35000, concept: 'Pensión', user: 'prueba' });
    expect(cobro.status).toBe(201);

    await request(app)
      .post(`/api/cajas/${cashDayId}/movimientos`)
      .send({ kind: 'INCOME', method: 'YAPE', amountCents: 20000, concept: 'Matrícula', user: 'prueba' });
    const gasto = await request(app)
      .post(`/api/cajas/${cashDayId}/movimientos`)
      .send({ kind: 'EXPENSE', method: 'CASH', amountCents: 5000, concept: 'Útiles', user: 'prueba' });

    const anulado = await request(app)
      .post(`/api/movimientos/${gasto.body.id}/anulacion`)
      .send({ reason: 'Registrado por error', user: 'prueba' });
    expect(anulado.status).toBe(204);

    const list = await request(app).get(`/api/cajas/${cashDayId}/movimientos`);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(3);
    expect(list.body[2]).toMatchObject({ state: 'VOIDED', voidReason: 'Registrado por error' });

    // Efectivo esperado: 100.00 de apertura + 350.00 cobrados en efectivo.
    // El Yape no entra al cajón y el gasto anulado no cuenta.
    const closed = await request(app).post(`/api/cajas/${cashDayId}/cierre`).send({ countedCents: 44000, user: 'prueba' });
    expect(closed.body).toEqual({ expectedCents: 45000, differenceCents: -1000 });

    const late = await request(app)
      .post(`/api/cajas/${cashDayId}/movimientos`)
      .send({ kind: 'INCOME', method: 'CASH', amountCents: 100, concept: 'Tarde', user: 'prueba' });
    expect(late.status).toBe(409);
  });

  it('responde 404 para una caja inexistente', async () => {
    const response = await request(app).get('/api/cajas/999999999/movimientos');
    expect(response.status).toBe(404);
  });
});
