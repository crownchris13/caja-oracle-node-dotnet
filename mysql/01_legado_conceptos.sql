-- =====================================================================
-- 01_legado_conceptos.sql  (MySQL, base "legado")
-- Tabla de ORIGEN de la migración: catálogo de conceptos de pago de un
-- sistema antiguo. Trae los problemas típicos de los datos reales:
--   * espacios sobrantes y mayúsculas/minúsculas mezcladas en el código
--   * TINYINT(1) usado como booleano (Oracle 19c no tiene BOOLEAN en tablas)
--   * montos en soles con decimales (en Oracle van en céntimos)
--   * fechas vacías o nulas
--   * tildes y ñ (hay que cuidar la codificación, utf8mb4 → AL32UTF8)
--   * 5 filas con un tipo que no existe ('pendiente'): la migración debe
--     rechazarlas con su motivo, no inventar un valor
-- Genera 5 000 filas para que se note el trabajo por lotes.
-- =====================================================================
USE legado;

DROP TABLE IF EXISTS payment_concepts;
CREATE TABLE payment_concepts (
    id             INT AUTO_INCREMENT PRIMARY KEY,
    code           VARCHAR(20)   NOT NULL,
    name           VARCHAR(150)  NOT NULL,
    kind           VARCHAR(10)   NOT NULL,           -- 'ingreso' / 'egreso'
    amount_soles   DECIMAL(10,2) NULL,
    active         TINYINT(1)    NOT NULL DEFAULT 1,
    updated_at     DATETIME      NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Generador de 5 000 filas con una CTE recursiva (MySQL 8+).
SET SESSION cte_max_recursion_depth = 10000;
INSERT INTO payment_concepts (code, name, kind, amount_soles, active, updated_at)
WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
SELECT
    CASE WHEN i % 7 = 0 THEN CONCAT('  con-', LPAD(i, 5, '0'), ' ')   -- código sucio
         ELSE CONCAT('CON-', LPAD(i, 5, '0')) END,
    CASE i % 4
        WHEN 0 THEN CONCAT('Pensión escolar nº ', i)
        WHEN 1 THEN CONCAT('Matrícula año ', 2000 + i % 27)
        WHEN 2 THEN CONCAT('Compra de útiles – lote ', i)
        ELSE        CONCAT('Taller de niños pequeños ', i) END,
    CASE WHEN i % 1000 = 0 THEN 'pendiente'                       -- 5 filas inválidas a propósito
         WHEN i % 5 = 0 THEN 'EGRESO' ELSE 'ingreso' END,
    CASE WHEN i % 50 = 0 THEN NULL ELSE ROUND(50 + (i * 7.31) % 900, 2) END,
    CASE WHEN i % 9 = 0 THEN 0 ELSE 1 END,
    CASE WHEN i % 40 = 0 THEN NULL ELSE TIMESTAMP('2024-01-01') + INTERVAL i HOUR END
FROM n;

SELECT COUNT(*) AS filas, SUM(amount_soles) AS total_soles FROM payment_concepts;
