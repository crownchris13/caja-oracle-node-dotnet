-- =====================================================================
-- 06_conceptos_destino.sql  (conectado como CAJA)
-- Tabla de DESTINO de la migración desde MySQL (ver migracion/).
-- Diferencias con el origen, a propósito:
--   * legacy_id guarda el id de MySQL: permite volver a correr la
--     migración sin duplicar (MERGE por legacy_id) y rastrear el origen.
--   * code limpio y en mayúsculas, ÚNICO.
--   * kind normalizado a INCOME/EXPENSE, como en cash_movements.
--   * montos en céntimos; active como 'S'/'N' (Oracle 19c no tiene
--     BOOLEAN en columnas; 23ai sí, pero la plaza pide 12c/19c).
-- =====================================================================
CREATE TABLE payment_concepts (
    id              NUMBER GENERATED ALWAYS AS IDENTITY,
    legacy_id       NUMBER(10)     NOT NULL,
    code            VARCHAR2(20)   NOT NULL,
    name            VARCHAR2(150)  NOT NULL,
    kind            VARCHAR2(10)   NOT NULL,
    amount_cents    NUMBER(12),
    active          CHAR(1)        DEFAULT 'S' NOT NULL,
    updated_at      DATE,
    migrated_at     TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT pk_payment_concepts        PRIMARY KEY (id),
    CONSTRAINT uq_payment_concepts_legacy UNIQUE (legacy_id),
    CONSTRAINT uq_payment_concepts_code   UNIQUE (code),
    CONSTRAINT ck_payment_concepts_kind   CHECK (kind IN ('INCOME', 'EXPENSE')),
    CONSTRAINT ck_payment_concepts_active CHECK (active IN ('S', 'N')),
    CONSTRAINT ck_payment_concepts_amount CHECK (amount_cents IS NULL OR amount_cents >= 0)
);
