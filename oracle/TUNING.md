# Ejercicio de tuning con EXPLAIN PLAN

**Consulta:** total cobrado por medio de pago en la institución 3 el
15/08/2025. Es el reporte típico de cierre de caja.

**Datos:** 219 000 movimientos (5 colegios × 365 días × 120 movimientos),
con estadísticas recogidas con `DBMS_STATS`. Script: [`05_tuning.sql`](05_tuning.sql).
Medido en Oracle AI Database 26ai Free (23.26.4) en Windows 10.

**Cómo se midió:** `EXPLAIN PLAN` da el plan *estimado*. Para el plan
*real* se usó el hint `GATHER_PLAN_STATISTICS` y
`DBMS_XPLAN.DISPLAY_CURSOR(format => 'ALLSTATS LAST')`, que muestra las
filas reales (**A-Rows**) y los bloques leídos (**Buffers**). Buffers es la
mejor medida del trabajo: no depende de si los datos ya estaban en caché.

## Resultado

| Paso | Cambio | Operación principal | Buffers | Filas estimadas / reales |
|---|---|---|---:|---|
| 1 | Sin índice; filtro `TRUNC(registered_at) = fecha` | `TABLE ACCESS FULL` | **2 350** | 430 / 119 |
| 2 | Índice `(institution_id, registered_at)`, pero con `TRUNC` | `INDEX RANGE SCAN` solo por institución + acceso a tabla | **258** | 430 / 119 |
| 3 | Misma lógica escrita como **rango** `>= día AND < día+1` | `INDEX RANGE SCAN` por institución **y** fecha + acceso a tabla | **124** | 119 / 119 |
| 4 | Índice **que cubre** `(institution_id, registered_at, state, method, amount_cents)` | Solo `INDEX RANGE SCAN`, no toca la tabla | **4** | 119 / 119 |

Los cuatro pasos devuelven exactamente el mismo resultado (5 medios de
pago, 119 movimientos confirmados). **De 2 350 a 4 bloques: unas 590 veces
menos trabajo.**

## Qué pasó en cada paso

### Paso 1: recorrido completo de la tabla

```
|*  2 |   TABLE ACCESS FULL| CASH_MOVEMENTS |  1 |  430 |  119 | 00:00:00.01 | 2350 |
   2 - filter("INSTITUTION_ID"=3 AND TRUNC(INTERNAL_FUNCTION("REGISTERED_AT"))=TO_DATE(...)
       AND "STATE"='CONFIRMED')
```

No hay índice que sirva, así que Oracle lee las 219 000 filas para quedarse
con 119. El optimizador estimó 430 filas porque no sabe cuántas filas
cumplen `TRUNC(columna) = valor` y usa un porcentaje fijo.

### Paso 2: hay índice, pero `TRUNC()` lo aprovecha a medias

```
|*  3 |    INDEX RANGE SCAN | IX_MOV_INST_TIME |  1 |  438 |  120 | 138 |
   3 - access("INSTITUTION_ID"=3)
       filter(TRUNC(INTERNAL_FUNCTION("REGISTERED_AT"))=TO_DATE(...))
```

En **Predicate Information** está la clave: `access` (lo que se usa para
*navegar* el índice) solo tiene `INSTITUTION_ID=3`. La fecha aparece como
`filter`: Oracle recorre las ~43 800 entradas de la institución 3 y a cada
una le aplica `TRUNC`. **Aplicar una función a una columna impide usarla
para buscar en un índice normal.**

### Paso 3: reescribir la condición como rango

```sql
AND registered_at >= TIMESTAMP '2025-08-15 00:00:00'
AND registered_at <  TIMESTAMP '2025-08-16 00:00:00'
```

```
|*  3 |    INDEX RANGE SCAN | IX_MOV_INST_TIME |  1 |  121 |  120 |   4 |
   3 - access("INSTITUTION_ID"=3 AND "REGISTERED_AT">=... AND "REGISTERED_AT"<...)
```

Ahora las dos columnas están en `access`: el índice va directo a las 120
entradas del día (**4 bloques**). Además la estimación pasa a ser exacta
(119), lo que ayuda al optimizador en consultas más grandes. Los otros 120
bloques salen de ir a la tabla por cada fila (`TABLE ACCESS BY INDEX ROWID`)
para leer `state`, `method` y `amount_cents`.

### Paso 4: índice que cubre la consulta

```
|*  2 |   INDEX RANGE SCAN| IX_MOV_REPORTE |  1 |  119 |  119 |   4 |
```

Como el índice ya contiene todas las columnas que usa la consulta, Oracle
**no visita la tabla**: desaparece `TABLE ACCESS BY INDEX ROWID`.

## Conclusiones para contar en una entrevista

1. **Leer el plan real, no solo el estimado.** `DISPLAY_CURSOR` con
   `ALLSTATS LAST` muestra si la estimación (E-Rows) se parece a la realidad
   (A-Rows). Si difieren mucho, el optimizador puede elegir mal.
2. **Mirar `access` y `filter`.** Una columna en `filter` de un
   `INDEX RANGE SCAN` es una señal de que el índice se usa a medias.
3. **No poner funciones sobre columnas indexadas** (`TRUNC`, `UPPER`,
   `TO_CHAR`, conversiones implícitas). Se reescribe como rango o, si no
   se puede, se crea un **índice basado en función**
   (`CREATE INDEX ... ON t (TRUNC(registered_at))`).
4. **Orden de columnas del índice:** primero las de igualdad
   (`institution_id`), después la de rango (`registered_at`).
5. **Índice que cubre:** muy rápido, pero cada índice hace más lentos los
   `INSERT` y ocupa espacio. En una tabla de caja (mucha escritura) se
   justifica solo para reportes frecuentes. Es una decisión, no una regla.
6. **Estadísticas al día** (`DBMS_STATS.GATHER_TABLE_STATS`): sin ellas el
   optimizador adivina.
