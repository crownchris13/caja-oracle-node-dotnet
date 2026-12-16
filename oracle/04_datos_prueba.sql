-- =====================================================================
-- 04_datos_prueba.sql  (conectado como CAJA)
-- Carga un año de cajas cerradas para 5 instituciones:
--   5 x 365 = 1 825 cajas  y  120 movimientos por caja = 219 000 filas.
--
-- Técnicas a explicar en la entrevista:
--  * INSERT ... SELECT: un solo viaje a la base en vez de 219 000 INSERT
--    sueltos desde un bucle (eso sería lentísimo).
--  * CONNECT BY LEVEL <= n: forma clásica de Oracle para generar n filas.
--  * Se APAGAN los triggers durante la carga masiva (no queremos 219 000
--    filas de auditoría de datos de prueba) y se vuelven a prender.
--  * Al final se recogen ESTADÍSTICAS: el optimizador decide los planes
--    según ellas; sin estadísticas al día, adivina.
-- Los valores salen de MOD(...), no de números al azar, para que el
-- resultado sea igual en cualquier máquina.
-- =====================================================================
SET TIMING ON

ALTER TRIGGER trg_cash_days_audit DISABLE;
ALTER TRIGGER trg_cash_movements_audit DISABLE;

INSERT INTO cash_days (institution_id, business_date, state, opening_cents, opened_by,
                       opened_at, closed_by, closed_at, counted_cents, expected_cents)
SELECT i.n,
       DATE '2025-01-01' + d.n - 1,
       'CLOSED',
       20000,
       'carga',
       CAST(DATE '2025-01-01' + d.n - 1 + 7.5/24 AS TIMESTAMP),
       'carga',
       CAST(DATE '2025-01-01' + d.n - 1 + 18.5/24 AS TIMESTAMP),
       0,
       0
  FROM (SELECT LEVEL n FROM dual CONNECT BY LEVEL <= 5)   i
 CROSS JOIN (SELECT LEVEL n FROM dual CONNECT BY LEVEL <= 365) d;

INSERT INTO cash_movements (institution_id, cash_day_id, kind, method, amount_cents,
                            concept, state, registered_by, registered_at)
SELECT d.institution_id,
       d.id,
       CASE WHEN MOD(m.n, 10) = 0 THEN 'EXPENSE' ELSE 'INCOME' END,
       CASE MOD(m.n + d.id, 5) WHEN 0 THEN 'CASH' WHEN 1 THEN 'YAPE' WHEN 2 THEN 'PLIN'
                               WHEN 3 THEN 'CARD' ELSE 'TRANSFER' END,
       500 + MOD(m.n * 37 + d.id * 13, 30000),
       CASE WHEN MOD(m.n, 10) = 0 THEN 'Compra de útiles de oficina' ELSE 'Pensión escolar' END,
       CASE WHEN MOD(m.n * d.id, 97) = 0 THEN 'VOIDED' ELSE 'CONFIRMED' END,
       'carga',
       CAST(d.business_date + 8/24 + m.n * 5/1440 AS TIMESTAMP)
  FROM cash_days d
 CROSS JOIN (SELECT LEVEL n FROM dual CONNECT BY LEVEL <= 120) m;

-- Cuadre de cada caja con un solo UPDATE y una subconsulta correlacionada.
-- (Llamar aquí a pkg_caja.efectivo_esperado daría ORA-04091 "tabla
-- mutante": una función no puede leer la tabla que se está actualizando.)
UPDATE cash_days d
   SET (expected_cents, counted_cents) = (
        SELECT d.opening_cents + NVL(SUM(CASE m.kind WHEN 'INCOME' THEN m.amount_cents
                                                     ELSE -m.amount_cents END), 0),
               d.opening_cents + NVL(SUM(CASE m.kind WHEN 'INCOME' THEN m.amount_cents
                                                     ELSE -m.amount_cents END), 0)
          FROM cash_movements m
         WHERE m.cash_day_id = d.id
           AND m.state  = 'CONFIRMED'
           AND m.method = 'CASH');

COMMIT;

ALTER TRIGGER trg_cash_days_audit ENABLE;
ALTER TRIGGER trg_cash_movements_audit ENABLE;

BEGIN
    DBMS_STATS.GATHER_SCHEMA_STATS(ownname => USER, cascade => TRUE);
END;
/

SELECT COUNT(*) AS cajas FROM cash_days;
SELECT COUNT(*) AS movimientos FROM cash_movements;
