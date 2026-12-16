import oracledb from 'oracledb';
import { createApp } from './app.js';
import { OracleCajaRepository } from './oracleCajaRepository.js';

/**
 * Punto de entrada: crea el pool de Oracle, levanta la API y, al
 * detenerla (Ctrl+C), cierra el pool ordenadamente.
 *
 * node-oracledb usa por defecto el modo "Thin": habla con Oracle
 * directamente en JavaScript, sin instalar Oracle Instant Client.
 */

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Falta la variable de entorno ${name}. Copia .env.example como .env.`);
  }
  return value;
}

const pool = await oracledb.createPool({
  user: requiredEnv('ORACLE_USER'),
  password: requiredEnv('ORACLE_PASSWORD'),
  connectString: requiredEnv('ORACLE_CONNECT_STRING'),
  poolMin: 1,
  poolMax: 10,
});

const port = Number(process.env.PORT ?? 3000);
const server = createApp(new OracleCajaRepository(pool)).listen(port, () => {
  console.log(`API de caja (Node + Oracle) escuchando en http://localhost:${port}`);
});

async function shutdown(): Promise<void> {
  server.close();
  await pool.close(10); // espera hasta 10 s a que terminen las consultas en curso
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
