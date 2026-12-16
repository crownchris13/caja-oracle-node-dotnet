-- =====================================================================
-- 00_crear_usuario.sql
-- Crea el esquema (usuario) CAJA dentro de la base enchufable FREEPDB1.
--
-- Se ejecuta como administrador. En Windows, el instalador mete a tu
-- usuario en el grupo ORA_DBA, así que puedes entrar SIN clave:
--     sqlplus / as sysdba @oracle/00_crear_usuario.sql <clave_de_caja>
--
-- Idea clave: en Oracle "usuario" y "esquema" son casi lo mismo. Las
-- tablas que crea CAJA viven en el esquema CAJA.
-- =====================================================================
WHENEVER SQLERROR EXIT SQL.SQLCODE

-- Una instalación de Oracle Free trae un contenedor (CDB) y dentro una
-- base enchufable (PDB) llamada FREEPDB1. Las apps trabajan en la PDB.
ALTER SESSION SET CONTAINER = FREEPDB1;

CREATE USER caja IDENTIFIED BY "&1"
    DEFAULT TABLESPACE users
    QUOTA UNLIMITED ON users;

-- Privilegios mínimos: conectarse y crear sus propios objetos.
GRANT CREATE SESSION, CREATE TABLE, CREATE SEQUENCE, CREATE PROCEDURE,
      CREATE TRIGGER, CREATE VIEW TO caja;

-- Para el ejercicio de tuning: ver los planes reales de ejecución.
GRANT SELECT ON v_$session    TO caja;
GRANT SELECT ON v_$sql        TO caja;
GRANT SELECT ON v_$sql_plan   TO caja;
GRANT SELECT ON v_$sql_plan_statistics_all TO caja;

PROMPT Usuario CAJA creado en FREEPDB1.
EXIT
