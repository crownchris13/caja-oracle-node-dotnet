-- =====================================================================
-- 03_triggers_auditoria.sql  (conectado como CAJA)
--
-- Un TRIGGER es código que Oracle ejecuta solo cuando pasa algo en una
-- tabla. Aquí, cada INSERT/UPDATE en las tablas de caja deja una fila en
-- cash_audits. Aunque alguien cambie datos sin pasar por el paquete
-- (por ejemplo desde SQL Developer), el cambio queda registrado.
--
-- :OLD y :NEW son la fila antes y después del cambio.
-- JSON_OBJECT (Oracle 12.2+) arma el detalle como JSON.
-- =====================================================================

CREATE OR REPLACE TRIGGER trg_cash_movements_audit
    AFTER INSERT OR UPDATE OR DELETE ON cash_movements
    FOR EACH ROW
DECLARE
    v_action  cash_audits.action%TYPE;
    v_changes cash_audits.changes%TYPE;
BEGIN
    -- Regla: los movimientos de dinero no se borran, se anulan.
    -- Si el trigger lanza un error, Oracle deshace la sentencia completa.
    IF DELETING THEN
        RAISE_APPLICATION_ERROR(-20010,
            'Los movimientos no se borran; use pkg_caja.anular_movimiento.');
    END IF;

    IF INSERTING THEN
        v_action := 'MOVEMENT_CREATED';
        SELECT JSON_OBJECT(
                   'kind'   VALUE :NEW.kind,
                   'method' VALUE :NEW.method,
                   'amount_cents' VALUE :NEW.amount_cents,
                   'concept' VALUE :NEW.concept,
                   'by'     VALUE :NEW.registered_by)
          INTO v_changes FROM dual;
    ELSIF :OLD.state = 'CONFIRMED' AND :NEW.state = 'VOIDED' THEN
        v_action := 'MOVEMENT_VOIDED';
        SELECT JSON_OBJECT(
                   'reason' VALUE :NEW.void_reason,
                   'by'     VALUE :NEW.voided_by,
                   'amount_cents' VALUE :OLD.amount_cents)
          INTO v_changes FROM dual;
    ELSE
        v_action := 'MOVEMENT_UPDATED';
        SELECT JSON_OBJECT(
                   'old' VALUE JSON_OBJECT('amount_cents' VALUE :OLD.amount_cents,
                                           'method' VALUE :OLD.method,
                                           'concept' VALUE :OLD.concept,
                                           'state' VALUE :OLD.state),
                   'new' VALUE JSON_OBJECT('amount_cents' VALUE :NEW.amount_cents,
                                           'method' VALUE :NEW.method,
                                           'concept' VALUE :NEW.concept,
                                           'state' VALUE :NEW.state))
          INTO v_changes FROM dual;
    END IF;

    INSERT INTO cash_audits (cash_day_id, cash_movement_id, action, changes)
    VALUES (:NEW.cash_day_id, :NEW.id, v_action, v_changes);
END;
/

CREATE OR REPLACE TRIGGER trg_cash_days_audit
    AFTER INSERT OR UPDATE ON cash_days
    FOR EACH ROW
DECLARE
    v_action  cash_audits.action%TYPE;
    v_changes cash_audits.changes%TYPE;
BEGIN
    IF INSERTING THEN
        v_action := 'DAY_OPENED';
        SELECT JSON_OBJECT('date' VALUE TO_CHAR(:NEW.business_date, 'YYYY-MM-DD'),
                           'opening_cents' VALUE :NEW.opening_cents,
                           'by' VALUE :NEW.opened_by)
          INTO v_changes FROM dual;
    ELSIF :OLD.state = 'OPEN' AND :NEW.state = 'CLOSED' THEN
        v_action := 'DAY_CLOSED';
        SELECT JSON_OBJECT('counted_cents'  VALUE :NEW.counted_cents,
                           'expected_cents' VALUE :NEW.expected_cents,
                           'difference_cents' VALUE :NEW.counted_cents - :NEW.expected_cents,
                           'by' VALUE :NEW.closed_by)
          INTO v_changes FROM dual;
    ELSE
        v_action := 'DAY_UPDATED';
        SELECT JSON_OBJECT('old_state' VALUE :OLD.state, 'new_state' VALUE :NEW.state)
          INTO v_changes FROM dual;
    END IF;

    INSERT INTO cash_audits (cash_day_id, action, changes)
    VALUES (:NEW.id, v_action, v_changes);
END;
/

SHOW ERRORS TRIGGER trg_cash_movements_audit
SHOW ERRORS TRIGGER trg_cash_days_audit
