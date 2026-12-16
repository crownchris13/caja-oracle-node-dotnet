-- =====================================================================
-- 05_tuning.sql  (conectado como CAJA, después de 04_datos_prueba.sql)
--
-- Consulta a mejorar: "¿cuánto se cobró por cada medio de pago en la
-- institución 3 el 15/08/2025?" (un reporte típico de cierre).
--
-- Dos herramientas:
--  * EXPLAIN PLAN FOR ... + DBMS_XPLAN.DISPLAY: el plan que Oracle
--    PIENSA usar (estimado, sin ejecutar).
--  * Hint GATHER_PLAN_STATISTICS + DBMS_XPLAN.DISPLAY_CURSOR: el plan
--    REAL ya ejecutado, con filas reales (A-Rows) y bloques leídos
--    (Buffers). Buffers es la mejor medida del trabajo hecho.
-- El resultado comentado está en oracle/TUNING.md.
-- =====================================================================
SET LINESIZE 200 PAGESIZE 200 SERVEROUTPUT OFF FEEDBACK OFF
COLUMN plan_table_output FORMAT A190

-- Para poder repetir el ejercicio: quitar índices de pasos anteriores.
BEGIN
    FOR ix IN (SELECT index_name FROM user_indexes
                WHERE index_name IN ('IX_MOV_INST_TIME', 'IX_MOV_REPORTE')) LOOP
        EXECUTE IMMEDIATE 'DROP INDEX ' || ix.index_name;
    END LOOP;
END;
/

PROMPT
PROMPT ===== PASO 1: sin índice, con TRUNC() sobre la columna =====
EXPLAIN PLAN FOR
SELECT method, SUM(amount_cents) total_cents, COUNT(*) movimientos
  FROM cash_movements
 WHERE institution_id = 3
   AND TRUNC(registered_at) = DATE '2025-08-15'
   AND state = 'CONFIRMED'
 GROUP BY method;
SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY(format => 'BASIC +ROWS +COST +PREDICATE'));

SELECT /*+ GATHER_PLAN_STATISTICS */ method, SUM(amount_cents) total_cents, COUNT(*) movimientos
  FROM cash_movements
 WHERE institution_id = 3
   AND TRUNC(registered_at) = DATE '2025-08-15'
   AND state = 'CONFIRMED'
 GROUP BY method;
SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR(format => 'ALLSTATS LAST'));

PROMPT
PROMPT ===== PASO 2: índice (institution_id, registered_at), pero seguimos con TRUNC() =====
CREATE INDEX ix_mov_inst_time ON cash_movements (institution_id, registered_at);

SELECT /*+ GATHER_PLAN_STATISTICS */ method, SUM(amount_cents) total_cents, COUNT(*) movimientos
  FROM cash_movements
 WHERE institution_id = 3
   AND TRUNC(registered_at) = DATE '2025-08-15'
   AND state = 'CONFIRMED'
 GROUP BY method;
SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR(format => 'ALLSTATS LAST'));

PROMPT
PROMPT ===== PASO 3: misma lógica escrita como RANGO (sin función sobre la columna) =====
SELECT /*+ GATHER_PLAN_STATISTICS */ method, SUM(amount_cents) total_cents, COUNT(*) movimientos
  FROM cash_movements
 WHERE institution_id = 3
   AND registered_at >= TIMESTAMP '2025-08-15 00:00:00'
   AND registered_at <  TIMESTAMP '2025-08-16 00:00:00'
   AND state = 'CONFIRMED'
 GROUP BY method;
SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR(format => 'ALLSTATS LAST'));

PROMPT
PROMPT ===== PASO 4: índice que "cubre" la consulta (Oracle no toca la tabla) =====
DROP INDEX ix_mov_inst_time;
CREATE INDEX ix_mov_reporte ON cash_movements (institution_id, registered_at, state, method, amount_cents);

SELECT /*+ GATHER_PLAN_STATISTICS */ method, SUM(amount_cents) total_cents, COUNT(*) movimientos
  FROM cash_movements
 WHERE institution_id = 3
   AND registered_at >= TIMESTAMP '2025-08-15 00:00:00'
   AND registered_at <  TIMESTAMP '2025-08-16 00:00:00'
   AND state = 'CONFIRMED'
 GROUP BY method;
SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR(format => 'ALLSTATS LAST'));
