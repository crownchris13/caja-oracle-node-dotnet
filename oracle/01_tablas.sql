-- =====================================================================
-- 01_tablas.sql  (conectado como CAJA)
-- Caja diaria simplificada, inspirada en el módulo Caja de CrowN Colegios.
--
-- Decisiones que conviene saber explicar:
--  * Los montos se guardan en CÉNTIMOS (NUMBER entero). Así no hay
--    errores de redondeo: S/ 12.50 se guarda como 1250.
--  * Columnas IDENTITY (desde Oracle 12c): Oracle genera el id solo,
--    sin tener que crear una secuencia y un trigger a mano.
--  * Los CHECK hacen que la base rechace datos inválidos aunque la app
--    tenga un error. La base es la última línea de defensa.
--  * Compatible con Oracle 12c, 19c y 23ai/26ai.
-- =====================================================================

CREATE TABLE cash_days (
    id               NUMBER GENERATED ALWAYS AS IDENTITY,
    institution_id   NUMBER(10)        NOT NULL,
    business_date    DATE              NOT NULL,
    state            VARCHAR2(10)      DEFAULT 'OPEN' NOT NULL,
    opening_cents    NUMBER(12)        DEFAULT 0 NOT NULL,
    opened_by        VARCHAR2(60)      NOT NULL,
    opened_at        TIMESTAMP         DEFAULT SYSTIMESTAMP NOT NULL,
    closed_by        VARCHAR2(60),
    closed_at        TIMESTAMP,
    counted_cents    NUMBER(12),
    expected_cents   NUMBER(12),
    CONSTRAINT pk_cash_days            PRIMARY KEY (id),
    CONSTRAINT uq_cash_days_inst_date  UNIQUE (institution_id, business_date),
    CONSTRAINT ck_cash_days_state      CHECK (state IN ('OPEN', 'CLOSED')),
    CONSTRAINT ck_cash_days_opening    CHECK (opening_cents >= 0),
    -- Si está cerrada, tiene que tener quién, cuándo y cuánto se contó.
    CONSTRAINT ck_cash_days_closed     CHECK (
        state = 'OPEN'
        OR (closed_by IS NOT NULL AND closed_at IS NOT NULL AND counted_cents IS NOT NULL)
    )
);

-- Regla de negocio: UNA sola caja abierta por institución.
-- Truco de Oracle: un índice ÚNICO basado en función. Para las cajas
-- cerradas la expresión vale NULL y Oracle no indexa filas donde toda la
-- clave es NULL, así que solo "compiten" las abiertas.
CREATE UNIQUE INDEX ux_cash_days_one_open
    ON cash_days (CASE WHEN state = 'OPEN' THEN institution_id END);

CREATE TABLE cash_movements (
    id               NUMBER GENERATED ALWAYS AS IDENTITY,
    institution_id   NUMBER(10)        NOT NULL,
    cash_day_id      NUMBER            NOT NULL,
    kind             VARCHAR2(10)      NOT NULL,
    method           VARCHAR2(10)      NOT NULL,
    amount_cents     NUMBER(12)        NOT NULL,
    concept          VARCHAR2(200)     NOT NULL,
    state            VARCHAR2(10)      DEFAULT 'CONFIRMED' NOT NULL,
    registered_by    VARCHAR2(60)      NOT NULL,
    registered_at    TIMESTAMP         DEFAULT SYSTIMESTAMP NOT NULL,
    voided_by        VARCHAR2(60),
    voided_at        TIMESTAMP,
    void_reason      VARCHAR2(400),
    CONSTRAINT pk_cash_movements        PRIMARY KEY (id),
    CONSTRAINT fk_cash_movements_day    FOREIGN KEY (cash_day_id) REFERENCES cash_days (id),
    CONSTRAINT ck_cash_movements_kind   CHECK (kind IN ('INCOME', 'EXPENSE')),
    CONSTRAINT ck_cash_movements_method CHECK (method IN ('CASH', 'YAPE', 'PLIN', 'CARD', 'TRANSFER')),
    CONSTRAINT ck_cash_movements_amount CHECK (amount_cents > 0),
    CONSTRAINT ck_cash_movements_state  CHECK (state IN ('CONFIRMED', 'VOIDED'))
);

-- Oracle NO crea índices automáticos en las claves foráneas (MySQL sí).
-- Sin este índice, borrar/actualizar un cash_day bloquea toda la tabla
-- hija y los JOIN por cash_day_id recorren la tabla completa.
CREATE INDEX ix_cash_movements_day ON cash_movements (cash_day_id, state, method);

CREATE TABLE cash_audits (
    id                 NUMBER GENERATED ALWAYS AS IDENTITY,
    cash_day_id        NUMBER            NOT NULL,
    cash_movement_id   NUMBER,
    action             VARCHAR2(30)      NOT NULL,
    changes            CLOB              NOT NULL,
    db_user            VARCHAR2(128)     DEFAULT SYS_CONTEXT('USERENV', 'SESSION_USER') NOT NULL,
    created_at         TIMESTAMP         DEFAULT SYSTIMESTAMP NOT NULL,
    CONSTRAINT pk_cash_audits         PRIMARY KEY (id),
    -- IS JSON (12c+): Oracle valida que el texto sea JSON bien formado.
    CONSTRAINT ck_cash_audits_json    CHECK (changes IS JSON)
);

CREATE INDEX ix_cash_audits_day ON cash_audits (cash_day_id, created_at);

COMMENT ON TABLE cash_days      IS 'Una caja por institución y por día de trabajo';
COMMENT ON TABLE cash_movements IS 'Cobros y gastos de la caja; no se borran, se anulan';
COMMENT ON TABLE cash_audits    IS 'Historial de cambios escrito por triggers';
