import mysql from 'mysql2/promise';
import oracledb from 'oracledb';
import { writeFileSync } from 'node:fs';
import { transformar, type FilaDestino, type FilaOrigen } from './transformar.js';

/**
 * Migra legado.payment_concepts (MySQL) → CAJA.payment_concepts (Oracle).
 *
 *   npm run migrar              migra de verdad
 *   npm run migrar -- --prueba  lee y transforma, pero no escribe en Oracle
 *
 * Patrón ETL (Extraer, Transformar, Cargar):
 *  1. EXTRAER por lotes con "keyset" (WHERE id > último ORDER BY id LIMIT n).
 *     Es mejor que LIMIT/OFFSET: OFFSET 4000 obliga a leer y descartar
 *     4000 filas; el keyset salta directo usando la clave primaria.
 *  2. TRANSFORMAR con una función pura; las filas que no pasan se guardan
 *     en rechazados.json con su motivo (nunca se pierden en silencio).
 *  3. CARGAR con executeMany + MERGE: un solo viaje a Oracle por lote, e
 *     idempotente (si se corre dos veces, actualiza en vez de duplicar).
 *  4. VERIFICAR: cantidad de filas y suma de montos en ambos lados.
 */

const TAMANO_LOTE = 1000;
const soloPrueba = process.argv.includes('--prueba');

function env(nombre: string): string {
  const valor = process.env[nombre];
  if (!valor) {
    throw new Error(`Falta ${nombre} en el .env de la raíz del proyecto.`);
  }
  return valor;
}

const MERGE_SQL = `
  MERGE INTO payment_concepts t
  USING (SELECT :legacyId AS legacy_id, :code AS code, :name AS name, :kind AS kind,
                :amountCents AS amount_cents, :active AS active, :updatedAt AS updated_at
           FROM dual) s
     ON (t.legacy_id = s.legacy_id)
   WHEN MATCHED THEN UPDATE
        SET t.code = s.code, t.name = s.name, t.kind = s.kind, t.amount_cents = s.amount_cents,
            t.active = s.active, t.updated_at = s.updated_at, t.migrated_at = SYSTIMESTAMP
   WHEN NOT MATCHED THEN INSERT (legacy_id, code, name, kind, amount_cents, active, updated_at)
        VALUES (s.legacy_id, s.code, s.name, s.kind, s.amount_cents, s.active, s.updated_at)`;

// bindDefs: le dice a Oracle el tipo y tamaño máximo de cada valor del lote.
const BIND_DEFS = {
  legacyId: { type: oracledb.NUMBER },
  code: { type: oracledb.STRING, maxSize: 20 },
  name: { type: oracledb.STRING, maxSize: 150 },
  kind: { type: oracledb.STRING, maxSize: 10 },
  amountCents: { type: oracledb.NUMBER },
  active: { type: oracledb.STRING, maxSize: 1 },
  updatedAt: { type: oracledb.DATE },
};

async function main(): Promise<void> {
  const origen = await mysql.createConnection({
    host: 'localhost',
    user: env('MYSQL_USER'),
    password: env('MYSQL_PASSWORD'),
    database: 'legado',
  });
  const destino = await oracledb.getConnection({
    user: env('ORACLE_USER'),
    password: env('ORACLE_PASSWORD'),
    connectString: env('ORACLE_CONNECT_STRING'),
  });

  const rechazados: Array<{ legacyId: number; motivo: string }> = [];
  let ultimoId = 0;
  let leidas = 0;
  let cargadas = 0;
  const inicio = Date.now();

  try {
    while (true) {
      const [filas] = await origen.query<mysql.RowDataPacket[]>(
        'SELECT id, code, name, kind, amount_soles, active, updated_at FROM payment_concepts WHERE id > ? ORDER BY id LIMIT ?',
        [ultimoId, TAMANO_LOTE],
      );
      if (filas.length === 0) {
        break;
      }
      leidas += filas.length;
      ultimoId = filas[filas.length - 1].id;

      const lote: FilaDestino[] = [];
      for (const fila of filas as unknown as FilaOrigen[]) {
        const resultado = transformar(fila);
        if (resultado.ok) {
          lote.push(resultado.fila);
        } else {
          rechazados.push({ legacyId: resultado.legacyId, motivo: resultado.motivo });
        }
      }

      if (!soloPrueba && lote.length > 0) {
        const binds = lote as unknown as Array<Record<string, oracledb.BindParameter>>;
        const resultado = await destino.executeMany(MERGE_SQL, binds, { bindDefs: BIND_DEFS, autoCommit: false });
        cargadas += resultado.rowsAffected ?? 0;
        // COMMIT por lote: si se corta a la mitad, se vuelve a correr y el
        // MERGE continúa sin duplicar lo ya cargado.
        await destino.commit();
      }
      console.log(`Lote hasta id ${ultimoId}: ${filas.length} leídas, ${lote.length} válidas`);
    }

    writeFileSync('rechazados.json', JSON.stringify(rechazados, null, 2));
    console.log(`\nLeídas: ${leidas} | Cargadas: ${cargadas} | Rechazadas: ${rechazados.length} | ${Date.now() - inicio} ms`);

    if (!soloPrueba) {
      await verificar(origen, destino, rechazados.map((r) => r.legacyId));
    }
  } finally {
    await origen.end();
    await destino.close();
  }
}

/**
 * Compara cantidad y suma de montos (en céntimos) entre origen y destino.
 * Del origen se descuentan las filas rechazadas: deben cuadrar las que
 * SÍ debían llegar.
 */
async function verificar(origen: mysql.Connection, destino: oracledb.Connection, rechazadas: number[]): Promise<void> {
  const [[mysqlTotales]] = await origen.query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS filas, CAST(COALESCE(SUM(amount_soles), 0) * 100 AS SIGNED) AS centimos
       FROM payment_concepts
      WHERE id NOT IN (?)`,
    [rechazadas.length > 0 ? rechazadas : [0]],
  );
  const oracleTotales = await destino.execute<[number, number]>(
    'SELECT COUNT(*), NVL(SUM(amount_cents), 0) FROM payment_concepts',
  );
  const [filasOracle, centimosOracle] = oracleTotales.rows![0];

  console.log(`\nVerificación (origen sin ${rechazadas.length} rechazadas)`);
  console.log('                     MySQL        Oracle');
  console.log(`Filas           ${String(mysqlTotales.filas).padStart(10)} ${String(filasOracle).padStart(13)}`);
  console.log(`Céntimos        ${String(mysqlTotales.centimos).padStart(10)} ${String(centimosOracle).padStart(13)}`);

  const cuadra = Number(mysqlTotales.filas) === filasOracle && Number(mysqlTotales.centimos) === centimosOracle;
  console.log(cuadra ? '\nOK: origen y destino cuadran.' : '\nATENCIÓN: no cuadran (revise rechazados.json).');
  if (!cuadra) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
