import oracledb from 'oracledb';
import type { CajaRepository, CashDay, CloseDayResult, Movement, NewMovementInput, OpenDayInput } from './caja.js';

/**
 * Implementación real del repositorio: cada método llama a un
 * procedimiento o función de pkg_caja con node-oracledb.
 *
 * Conceptos que se practican aquí:
 *  - Pool de conexiones: abrir una conexión a Oracle es caro; el pool
 *    las reutiliza. Cada petición toma una y la DEVUELVE en el finally.
 *  - Bind variables (:nombre): los valores viajan aparte del SQL. Evitan
 *    inyección SQL y permiten que Oracle reutilice el plan ya compilado.
 *  - BIND_OUT: para leer los parámetros OUT del procedimiento.
 *  - oracledb.CURSOR: para leer un SYS_REFCURSOR devuelto por PL/SQL.
 *  - autoCommit: cada llamada es una transacción completa. El paquete
 *    NO hace COMMIT; decide quien lo llama (buena práctica en PL/SQL).
 */

type Row = Record<string, unknown>;

export class OracleCajaRepository implements CajaRepository {
  constructor(private readonly pool: oracledb.Pool) {}

  private async withConnection<T>(work: (connection: oracledb.Connection) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();
    try {
      return await work(connection);
    } finally {
      await connection.close(); // devuelve la conexión al pool
    }
  }

  async openDay(input: OpenDayInput): Promise<number> {
    return this.withConnection(async (connection) => {
      const result = await connection.execute<{ id: number }>(
        `BEGIN
           pkg_caja.abrir_caja(:institutionId, TO_DATE(:businessDate, 'YYYY-MM-DD'),
                               :openingCents, :usr, :id);
         END;`,
        {
          institutionId: input.institutionId,
          businessDate: input.businessDate,
          openingCents: input.openingCents,
          usr: input.user,
          id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        },
        { autoCommit: true },
      );
      return result.outBinds!.id;
    });
  }

  async addMovement(cashDayId: number, input: NewMovementInput): Promise<number> {
    return this.withConnection(async (connection) => {
      const result = await connection.execute<{ id: number }>(
        `BEGIN
           pkg_caja.registrar_movimiento(:cashDayId, :kind, :method, :amountCents,
                                         :concept, :usr, :id);
         END;`,
        {
          cashDayId,
          kind: input.kind,
          method: input.method,
          amountCents: input.amountCents,
          concept: input.concept,
          usr: input.user,
          id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        },
        { autoCommit: true },
      );
      return result.outBinds!.id;
    });
  }

  async voidMovement(movementId: number, reason: string, user: string): Promise<void> {
    await this.withConnection((connection) =>
      connection.execute(
        `BEGIN pkg_caja.anular_movimiento(:movementId, :reason, :usr); END;`,
        { movementId, reason, usr: user },
        { autoCommit: true },
      ),
    );
  }

  async closeDay(cashDayId: number, countedCents: number, user: string): Promise<CloseDayResult> {
    return this.withConnection(async (connection) => {
      const result = await connection.execute<{ expected: number; difference: number }>(
        `BEGIN pkg_caja.cerrar_caja(:cashDayId, :countedCents, :usr, :expected, :difference); END;`,
        {
          cashDayId,
          countedCents,
          usr: user,
          expected: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
          difference: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        },
        { autoCommit: true },
      );
      return { expectedCents: result.outBinds!.expected, differenceCents: result.outBinds!.difference };
    });
  }

  async listMovements(cashDayId: number): Promise<Movement[]> {
    return this.withConnection(async (connection) => {
      // Primero confirmamos que la caja exista, para devolver 404 y no [].
      await connection.execute(`BEGIN :x := pkg_caja.efectivo_esperado(:cashDayId); END;`, {
        x: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        cashDayId,
      });

      const result = await connection.execute<{ cursor: oracledb.ResultSet<Row> }>(
        `BEGIN :cursor := pkg_caja.listar_movimientos(:cashDayId); END;`,
        { cursor: { dir: oracledb.BIND_OUT, type: oracledb.CURSOR }, cashDayId },
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      );
      const resultSet = result.outBinds!.cursor;
      try {
        const rows = await resultSet.getRows(); // sin argumento: todas las filas
        return rows.map(toMovement);
      } finally {
        await resultSet.close(); // un cursor sin cerrar es una fuga en Oracle
      }
    });
  }

  async listDays(institutionId: number, limit: number): Promise<CashDay[]> {
    return this.withConnection(async (connection) => {
      const result = await connection.execute<Row>(
        `SELECT id, institution_id, TO_CHAR(business_date, 'YYYY-MM-DD') AS business_date,
                state, opening_cents, opened_by, counted_cents, expected_cents
           FROM cash_days
          WHERE institution_id = :institutionId
          ORDER BY business_date DESC
          FETCH FIRST :limit ROWS ONLY`,
        { institutionId, limit },
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      );
      return (result.rows ?? []).map((row) => ({
        id: Number(row.ID),
        institutionId: Number(row.INSTITUTION_ID),
        businessDate: String(row.BUSINESS_DATE),
        state: row.STATE as CashDay['state'],
        openingCents: Number(row.OPENING_CENTS),
        openedBy: String(row.OPENED_BY),
        countedCents: row.COUNTED_CENTS === null ? null : Number(row.COUNTED_CENTS),
        expectedCents: row.EXPECTED_CENTS === null ? null : Number(row.EXPECTED_CENTS),
      }));
    });
  }
}

/** Oracle devuelve los nombres de columna en MAYÚSCULAS. */
function toMovement(row: Row): Movement {
  return {
    id: Number(row.ID),
    kind: row.KIND as Movement['kind'],
    method: row.METHOD as Movement['method'],
    amountCents: Number(row.AMOUNT_CENTS),
    concept: String(row.CONCEPT),
    state: row.STATE as Movement['state'],
    registeredBy: String(row.REGISTERED_BY),
    registeredAt: (row.REGISTERED_AT as Date).toISOString(),
    voidReason: (row.VOID_REASON as string | null) ?? null,
  };
}
