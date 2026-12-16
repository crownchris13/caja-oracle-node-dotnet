-- =====================================================================
-- 02_paquete_caja.sql  (conectado como CAJA)
--
-- Un PAQUETE agrupa procedimientos y funciones relacionados. Tiene dos
-- partes:
--   * La ESPECIFICACIÓN (spec): lo público, "el contrato". Es lo que
--     ven las APIs de Node y C#.
--   * El CUERPO (body): la implementación. Se puede recompilar sin
--     invalidar a quien solo depende de la spec.
--
-- Toda la lógica de negocio de la caja vive aquí, dentro de la base:
-- cualquier sistema que la use (Node, .NET, un reporte) respeta las
-- mismas reglas.
-- =====================================================================

CREATE OR REPLACE PACKAGE pkg_caja AS

    -- Errores de negocio. Oracle reserva -20000 a -20999 para la app.
    c_err_caja_duplicada   CONSTANT PLS_INTEGER := -20001;
    c_err_otra_abierta     CONSTANT PLS_INTEGER := -20002;
    c_err_caja_no_existe   CONSTANT PLS_INTEGER := -20003;
    c_err_caja_cerrada     CONSTANT PLS_INTEGER := -20004;
    c_err_dato_invalido    CONSTANT PLS_INTEGER := -20005;
    c_err_mov_no_existe    CONSTANT PLS_INTEGER := -20006;

    -- Abre la caja de una institución para una fecha.
    PROCEDURE abrir_caja (
        p_institution_id  IN  cash_days.institution_id%TYPE,
        p_business_date   IN  cash_days.business_date%TYPE,
        p_opening_cents   IN  cash_days.opening_cents%TYPE,
        p_user            IN  cash_days.opened_by%TYPE,
        o_cash_day_id     OUT cash_days.id%TYPE
    );

    -- Registra un cobro (INCOME) o un gasto (EXPENSE) en una caja abierta.
    PROCEDURE registrar_movimiento (
        p_cash_day_id     IN  cash_movements.cash_day_id%TYPE,
        p_kind            IN  cash_movements.kind%TYPE,
        p_method          IN  cash_movements.method%TYPE,
        p_amount_cents    IN  cash_movements.amount_cents%TYPE,
        p_concept         IN  cash_movements.concept%TYPE,
        p_user            IN  cash_movements.registered_by%TYPE,
        o_movement_id     OUT cash_movements.id%TYPE
    );

    -- Anula un movimiento (nunca se borra) mientras la caja siga abierta.
    PROCEDURE anular_movimiento (
        p_movement_id     IN  cash_movements.id%TYPE,
        p_reason          IN  cash_movements.void_reason%TYPE,
        p_user            IN  cash_movements.voided_by%TYPE
    );

    -- Cierra la caja: compara el efectivo contado con el esperado.
    PROCEDURE cerrar_caja (
        p_cash_day_id     IN  cash_days.id%TYPE,
        p_counted_cents   IN  cash_days.counted_cents%TYPE,
        p_user            IN  cash_days.closed_by%TYPE,
        o_expected_cents  OUT cash_days.expected_cents%TYPE,
        o_difference      OUT NUMBER
    );

    -- Efectivo que DEBERÍA haber: apertura + cobros en efectivo - gastos
    -- en efectivo. Yape, tarjeta, etc. no entran al cajón.
    FUNCTION efectivo_esperado (
        p_cash_day_id     IN  cash_days.id%TYPE
    ) RETURN NUMBER;

    -- Devuelve un cursor (REF CURSOR) con los movimientos de una caja.
    -- node-oracledb y ODP.NET lo leen como un conjunto de filas.
    FUNCTION listar_movimientos (
        p_cash_day_id     IN  cash_days.id%TYPE
    ) RETURN SYS_REFCURSOR;

END pkg_caja;
/

CREATE OR REPLACE PACKAGE BODY pkg_caja AS

    -- -----------------------------------------------------------------
    -- Privado: bloquea la fila de la caja (SELECT ... FOR UPDATE) y la
    -- devuelve. Bloquear evita que dos cajeros cierren y registren al
    -- mismo tiempo: el segundo espera a que el primero haga COMMIT.
    -- -----------------------------------------------------------------
    FUNCTION bloquear_caja (p_cash_day_id IN cash_days.id%TYPE)
        RETURN cash_days%ROWTYPE
    IS
        v_caja cash_days%ROWTYPE;
    BEGIN
        SELECT *
          INTO v_caja
          FROM cash_days
         WHERE id = p_cash_day_id
           FOR UPDATE;
        RETURN v_caja;
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            RAISE_APPLICATION_ERROR(c_err_caja_no_existe,
                'La caja ' || p_cash_day_id || ' no existe.');
    END bloquear_caja;

    PROCEDURE exigir_texto (p_valor IN VARCHAR2, p_campo IN VARCHAR2) IS
    BEGIN
        IF p_valor IS NULL OR TRIM(p_valor) IS NULL THEN
            RAISE_APPLICATION_ERROR(c_err_dato_invalido,
                'El campo ' || p_campo || ' es obligatorio.');
        END IF;
    END exigir_texto;

    -- -----------------------------------------------------------------
    PROCEDURE abrir_caja (
        p_institution_id  IN  cash_days.institution_id%TYPE,
        p_business_date   IN  cash_days.business_date%TYPE,
        p_opening_cents   IN  cash_days.opening_cents%TYPE,
        p_user            IN  cash_days.opened_by%TYPE,
        o_cash_day_id     OUT cash_days.id%TYPE
    ) IS
    BEGIN
        exigir_texto(p_user, 'usuario');
        IF p_institution_id IS NULL OR p_business_date IS NULL THEN
            RAISE_APPLICATION_ERROR(c_err_dato_invalido,
                'Institución y fecha son obligatorias.');
        END IF;
        IF p_opening_cents IS NULL OR p_opening_cents < 0 THEN
            RAISE_APPLICATION_ERROR(c_err_dato_invalido,
                'El monto de apertura no puede ser negativo.');
        END IF;

        INSERT INTO cash_days (institution_id, business_date, opening_cents, opened_by)
        VALUES (p_institution_id, TRUNC(p_business_date), p_opening_cents, p_user)
        RETURNING id INTO o_cash_day_id;

    EXCEPTION
        -- DUP_VAL_ON_INDEX salta cuando se viola un índice único. Miramos
        -- el mensaje para saber CUÁL y devolver un error entendible.
        WHEN DUP_VAL_ON_INDEX THEN
            IF INSTR(SQLERRM, 'UX_CASH_DAYS_ONE_OPEN') > 0 THEN
                RAISE_APPLICATION_ERROR(c_err_otra_abierta,
                    'Ya hay otra caja abierta en esta institución. Ciérrala primero.');
            ELSE
                RAISE_APPLICATION_ERROR(c_err_caja_duplicada,
                    'Ya existe una caja para el ' || TO_CHAR(p_business_date, 'DD/MM/YYYY') || '.');
            END IF;
    END abrir_caja;

    -- -----------------------------------------------------------------
    PROCEDURE registrar_movimiento (
        p_cash_day_id     IN  cash_movements.cash_day_id%TYPE,
        p_kind            IN  cash_movements.kind%TYPE,
        p_method          IN  cash_movements.method%TYPE,
        p_amount_cents    IN  cash_movements.amount_cents%TYPE,
        p_concept         IN  cash_movements.concept%TYPE,
        p_user            IN  cash_movements.registered_by%TYPE,
        o_movement_id     OUT cash_movements.id%TYPE
    ) IS
        v_caja cash_days%ROWTYPE;
    BEGIN
        exigir_texto(p_concept, 'concepto');
        exigir_texto(p_user, 'usuario');
        IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
            RAISE_APPLICATION_ERROR(c_err_dato_invalido, 'El monto debe ser mayor que cero.');
        END IF;
        IF UPPER(p_kind) NOT IN ('INCOME', 'EXPENSE') OR p_kind IS NULL THEN
            RAISE_APPLICATION_ERROR(c_err_dato_invalido, 'Tipo inválido: use INCOME o EXPENSE.');
        END IF;
        IF UPPER(p_method) NOT IN ('CASH', 'YAPE', 'PLIN', 'CARD', 'TRANSFER') OR p_method IS NULL THEN
            RAISE_APPLICATION_ERROR(c_err_dato_invalido, 'Medio de pago inválido.');
        END IF;

        v_caja := bloquear_caja(p_cash_day_id);
        IF v_caja.state <> 'OPEN' THEN
            RAISE_APPLICATION_ERROR(c_err_caja_cerrada,
                'La caja ' || p_cash_day_id || ' está cerrada.');
        END IF;

        INSERT INTO cash_movements
            (institution_id, cash_day_id, kind, method, amount_cents, concept, registered_by)
        VALUES
            (v_caja.institution_id, p_cash_day_id, UPPER(p_kind), UPPER(p_method),
             p_amount_cents, TRIM(p_concept), p_user)
        RETURNING id INTO o_movement_id;
    END registrar_movimiento;

    -- -----------------------------------------------------------------
    PROCEDURE anular_movimiento (
        p_movement_id     IN  cash_movements.id%TYPE,
        p_reason          IN  cash_movements.void_reason%TYPE,
        p_user            IN  cash_movements.voided_by%TYPE
    ) IS
        v_day_id  cash_movements.cash_day_id%TYPE;
        v_state   cash_movements.state%TYPE;
        v_caja    cash_days%ROWTYPE;
    BEGIN
        exigir_texto(p_reason, 'motivo');
        exigir_texto(p_user, 'usuario');

        BEGIN
            SELECT cash_day_id, state INTO v_day_id, v_state
              FROM cash_movements WHERE id = p_movement_id;
        EXCEPTION
            WHEN NO_DATA_FOUND THEN
                RAISE_APPLICATION_ERROR(c_err_mov_no_existe,
                    'El movimiento ' || p_movement_id || ' no existe.');
        END;

        v_caja := bloquear_caja(v_day_id);
        IF v_caja.state <> 'OPEN' THEN
            RAISE_APPLICATION_ERROR(c_err_caja_cerrada, 'No se anula en una caja cerrada.');
        END IF;
        IF v_state = 'VOIDED' THEN
            RAISE_APPLICATION_ERROR(c_err_dato_invalido, 'El movimiento ya estaba anulado.');
        END IF;

        UPDATE cash_movements
           SET state = 'VOIDED', voided_by = p_user,
               voided_at = SYSTIMESTAMP, void_reason = TRIM(p_reason)
         WHERE id = p_movement_id;
    END anular_movimiento;

    -- -----------------------------------------------------------------
    FUNCTION efectivo_esperado (p_cash_day_id IN cash_days.id%TYPE) RETURN NUMBER IS
        v_total NUMBER;
    BEGIN
        SELECT d.opening_cents
               + NVL(SUM(CASE m.kind WHEN 'INCOME'  THEN m.amount_cents END), 0)
               - NVL(SUM(CASE m.kind WHEN 'EXPENSE' THEN m.amount_cents END), 0)
          INTO v_total
          FROM cash_days d
          LEFT JOIN cash_movements m
                 ON m.cash_day_id = d.id
                AND m.state  = 'CONFIRMED'
                AND m.method = 'CASH'
         WHERE d.id = p_cash_day_id
         GROUP BY d.opening_cents;
        RETURN v_total;
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            RAISE_APPLICATION_ERROR(c_err_caja_no_existe,
                'La caja ' || p_cash_day_id || ' no existe.');
    END efectivo_esperado;

    -- -----------------------------------------------------------------
    PROCEDURE cerrar_caja (
        p_cash_day_id     IN  cash_days.id%TYPE,
        p_counted_cents   IN  cash_days.counted_cents%TYPE,
        p_user            IN  cash_days.closed_by%TYPE,
        o_expected_cents  OUT cash_days.expected_cents%TYPE,
        o_difference      OUT NUMBER
    ) IS
        v_caja cash_days%ROWTYPE;
    BEGIN
        exigir_texto(p_user, 'usuario');
        IF p_counted_cents IS NULL OR p_counted_cents < 0 THEN
            RAISE_APPLICATION_ERROR(c_err_dato_invalido, 'El efectivo contado no puede ser negativo.');
        END IF;

        v_caja := bloquear_caja(p_cash_day_id);
        IF v_caja.state <> 'OPEN' THEN
            RAISE_APPLICATION_ERROR(c_err_caja_cerrada, 'La caja ya estaba cerrada.');
        END IF;

        o_expected_cents := efectivo_esperado(p_cash_day_id);
        o_difference     := p_counted_cents - o_expected_cents;

        UPDATE cash_days
           SET state = 'CLOSED', closed_by = p_user, closed_at = SYSTIMESTAMP,
               counted_cents = p_counted_cents, expected_cents = o_expected_cents
         WHERE id = p_cash_day_id;
    END cerrar_caja;

    -- -----------------------------------------------------------------
    FUNCTION listar_movimientos (p_cash_day_id IN cash_days.id%TYPE) RETURN SYS_REFCURSOR IS
        v_cursor SYS_REFCURSOR;
    BEGIN
        OPEN v_cursor FOR
            SELECT id, kind, method, amount_cents, concept, state,
                   registered_by, registered_at, void_reason
              FROM cash_movements
             WHERE cash_day_id = p_cash_day_id
             ORDER BY id;
        RETURN v_cursor;
    END listar_movimientos;

END pkg_caja;
/

SHOW ERRORS PACKAGE pkg_caja
SHOW ERRORS PACKAGE BODY pkg_caja
