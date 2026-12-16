import express, { type NextFunction, type Request, type Response } from 'express';
import type { CajaRepository } from './caja.js';
import { toHttpError } from './errors.js';
import { parseClose, parseId, parseMovement, parseOpenDay, parseVoid } from './validation.js';

/**
 * Crea la aplicación Express. Recibe el repositorio como parámetro para
 * que las pruebas puedan pasar uno falso.
 *
 * Rutas (REST: sustantivos en la URL, verbos HTTP para la acción):
 *   GET  /health                          ¿está viva la API?
 *   GET  /api/cajas?institutionId=1       últimas cajas de una institución
 *   POST /api/cajas                       abrir caja
 *   GET  /api/cajas/:id/movimientos       listar movimientos
 *   POST /api/cajas/:id/movimientos       registrar cobro o gasto
 *   POST /api/cajas/:id/cierre            cerrar caja
 *   POST /api/movimientos/:id/anulacion   anular movimiento
 */
export function createApp(repository: CajaRepository): express.Express {
  const app = express();
  app.use(express.json({ limit: '20kb' }));

  app.get('/health', (_request, response) => {
    response.json({ status: 'ok' });
  });

  app.get('/api/cajas', async (request, response) => {
    const institutionId = parseId(String(request.query.institutionId), 'institutionId');
    const limit = Math.min(Number(request.query.limit ?? 30) || 30, 100);
    response.json(await repository.listDays(institutionId, limit));
  });

  app.post('/api/cajas', async (request, response) => {
    const id = await repository.openDay(parseOpenDay(request.body));
    response.status(201).location(`/api/cajas/${id}`).json({ id });
  });

  app.get('/api/cajas/:id/movimientos', async (request, response) => {
    response.json(await repository.listMovements(parseId(request.params.id)));
  });

  app.post('/api/cajas/:id/movimientos', async (request, response) => {
    const id = await repository.addMovement(parseId(request.params.id), parseMovement(request.body));
    response.status(201).json({ id });
  });

  app.post('/api/cajas/:id/cierre', async (request, response) => {
    const { countedCents, user } = parseClose(request.body);
    response.json(await repository.closeDay(parseId(request.params.id), countedCents, user));
  });

  app.post('/api/movimientos/:id/anulacion', async (request, response) => {
    const { reason, user } = parseVoid(request.body);
    await repository.voidMovement(parseId(request.params.id), reason, user);
    response.status(204).end();
  });

  // Express 5 pasa aquí los errores de las funciones async automáticamente.
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if ((error as { type?: string }).type === 'entity.parse.failed') {
      response.status(400).json({ error: 'El JSON enviado no es válido.' });
      return;
    }
    const { status, message } = toHttpError(error);
    response.status(status).json({ error: message });
  });

  return app;
}
