# Portafolio: Caja diaria en Oracle, Node.js y .NET

[![CI](https://github.com/crownchris13/caja-oracle-node-dotnet/actions/workflows/ci.yml/badge.svg)](https://github.com/crownchris13/caja-oracle-node-dotnet/actions/workflows/ci.yml)

Proyecto de práctica para un puesto de **analista programador**. Es una
**caja diaria** simplificada, inspirada en el módulo de caja de un sistema
escolar real que desarrollé en PHP/Laravel. La idea es mostrar la misma
lógica de negocio hecha con varias tecnologías:

| Parte | Tecnología | Qué demuestra |
|---|---|---|
| [`oracle/`](oracle/) | Oracle Database 19c/23ai/26ai, **PL/SQL** | Esquema, paquete con procedimientos, triggers de auditoría, índices y un ejercicio de **tuning con EXPLAIN PLAN** |
| [`api-node/`](api-node/) | **TypeScript + Node.js + node-oracledb** | API REST que llama al paquete PL/SQL |
| [`api-dotnet/`](api-dotnet/) | **C# + ASP.NET Core 8 + Entity Framework Core** sobre MySQL | La misma API, con la lógica en C# |
| [`migracion/`](migracion/) | TypeScript, mysql2, node-oracledb | **Migración de datos** de MySQL a Oracle por lotes |
| [`azure-pipelines.yml`](azure-pipelines.yml) y [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | **Azure DevOps** y **GitHub Actions** | Compila y prueba todo en cada push, incluido Oracle real en Docker |

---

## 1. El negocio en 30 segundos

Cada colegio (institución) abre **una caja por día**. Durante el día se
registran **cobros** (pensiones, matrículas) y **gastos**, cada uno con su
medio de pago (efectivo, Yape, Plin, tarjeta, transferencia). Al final del
día se **cierra** la caja: se cuenta el efectivo del cajón y el sistema lo
compara con lo esperado.

**Efectivo esperado** = monto de apertura + cobros en efectivo − gastos en
efectivo. Yape o tarjeta no entran al cajón, y los movimientos anulados
no cuentan.

Reglas que hace cumplir la base (no solo la aplicación):

- Una sola caja por institución y fecha.
- Una sola caja **abierta** por institución a la vez.
- Los montos son enteros en **céntimos** (S/ 12.50 → `1250`): sin
  errores de redondeo.
- Un movimiento **nunca se borra**: se anula con un motivo.
- Todo cambio queda en una tabla de **auditoría**.

---

## 2. Oracle y PL/SQL (`oracle/`)

| Script | Qué hace |
|---|---|
| `00_crear_usuario.sql` | Crea el esquema `CAJA` en la base enchufable `FREEPDB1` |
| `01_tablas.sql` | `cash_days`, `cash_movements`, `cash_audits`, restricciones e índices |
| `02_paquete_caja.sql` | Paquete `pkg_caja`: abrir, registrar, anular, cerrar, listar |
| `03_triggers_auditoria.sql` | Triggers que escriben en `cash_audits` |
| `04_datos_prueba.sql` | Carga 219 000 movimientos (un año, 5 colegios) |
| `05_tuning.sql` | Ejercicio de optimización, explicado en [`oracle/TUNING.md`](oracle/TUNING.md) |
| `06_conceptos_destino.sql` | Tabla destino de la migración |

### Puntos para contar en la entrevista

- **Paquete = especificación + cuerpo.** La especificación es el contrato
  público que usan las APIs; el cuerpo se puede recompilar sin romperlas.
- **Errores de negocio con `RAISE_APPLICATION_ERROR(-20001..-20006)`.** La
  API los traduce a códigos HTTP (409, 404, 422).
- **Concurrencia pesimista:** `SELECT ... FOR UPDATE` bloquea la fila de la
  caja; si dos cajeros registran y cierran a la vez, el segundo espera.
- **El paquete no hace `COMMIT`:** lo decide quien llama. Así varias
  operaciones pueden ir en una sola transacción.
- **Índice único por función** para "una sola caja abierta":
  `CREATE UNIQUE INDEX ... ON cash_days (CASE WHEN state = 'OPEN' THEN institution_id END)`.
  Oracle no indexa las filas cuya clave es toda NULL, así que solo compiten
  las abiertas.
- **Oracle no indexa las claves foráneas solo** (MySQL sí). Sin ese índice,
  los JOIN recorren la tabla hija y los borrados del padre la bloquean entera.
- **`SYS_REFCURSOR`** para devolver filas desde PL/SQL a Node.
- **Triggers con `:OLD` / `:NEW` y `JSON_OBJECT`**; el trigger también
  impide `DELETE` sobre movimientos.
- **Carga masiva con `INSERT ... SELECT` y `CONNECT BY LEVEL`**, apagando
  los triggers durante la carga y recogiendo estadísticas al final con
  `DBMS_STATS`.
- **ORA-04091 (tabla mutante):** una función no puede leer la tabla que el
  mismo `UPDATE` está modificando. Se resolvió con una subconsulta
  correlacionada.

### Tuning

Consulta: total por medio de pago de un colegio en un día, sobre 219 000
movimientos. Medido con `DBMS_XPLAN.DISPLAY_CURSOR` (bloques leídos):

| Paso | Cambio | Bloques leídos |
|---|---|---:|
| 1 | Sin índice, `TRUNC(registered_at) = fecha` → `TABLE ACCESS FULL` | 2 350 |
| 2 | Índice `(institution_id, registered_at)`, pero `TRUNC` deja la fecha como *filter* | 258 |
| 3 | Fecha reescrita como rango `>= día AND < día+1` | 124 |
| 4 | Índice que cubre la consulta (no toca la tabla) | **4** |

Explicación completa con los planes reales en [`oracle/TUNING.md`](oracle/TUNING.md).

---

## 3. API REST en Node.js + TypeScript (`api-node/`)

Llama al paquete PL/SQL con **node-oracledb** en modo *Thin* (no necesita
instalar Oracle Client).

| Método y ruta | Acción | Llama a |
|---|---|---|
| `GET /health` | ¿Está viva? | — |
| `GET /api/cajas?institutionId=1` | Últimas cajas | `SELECT ... FETCH FIRST n ROWS ONLY` |
| `POST /api/cajas` | Abrir caja | `pkg_caja.abrir_caja` |
| `GET /api/cajas/:id/movimientos` | Listar movimientos | `pkg_caja.listar_movimientos` (REF CURSOR) |
| `POST /api/cajas/:id/movimientos` | Registrar cobro o gasto | `pkg_caja.registrar_movimiento` |
| `POST /api/cajas/:id/cierre` | Cerrar caja | `pkg_caja.cerrar_caja` |
| `POST /api/movimientos/:id/anulacion` | Anular movimiento | `pkg_caja.anular_movimiento` |

Puntos clave:

- **Pool de conexiones**: cada petición pide una conexión y la devuelve en
  un `finally`.
- **Bind variables** (`:nombre`): evitan la inyección SQL y permiten que
  Oracle reutilice el plan compilado.
- **Parámetros OUT** con `BIND_OUT` y **cursores** con `oracledb.CURSOR`
  (siempre se cierran).
- **Inversión de dependencias**: `app.ts` solo conoce la interfaz
  `CajaRepository`. Las pruebas unitarias usan un repositorio falso en
  memoria; la versión real está en `oracleCajaRepository.ts`.
- **Errores**: los de negocio (`ORA-2000x`) se traducen a 404/409/422; los
  inesperados se ocultan detrás de un 500 genérico para no filtrar detalles.

---

## 4. API en ASP.NET Core + Entity Framework Core (`api-dotnet/`)

Las mismas rutas y las mismas reglas, pero **la lógica vive en C#** y la
base es **MySQL** (EF Core con el proveedor Pomelo).

| Archivo | Qué es |
|---|---|
| `Models/Entities.cs` | Entidades (cada clase es una tabla) |
| `Data/CajaDbContext.cs` | Mapeo con Fluent API, índices, CHECK y **auditoría en `SaveChangesAsync`** |
| `Data/Migrations/` | Migración generada con `dotnet ef migrations add` |
| `Services/CajaService.cs` | Reglas de negocio (equivalente a `pkg_caja`) |
| `Controllers/` | Controladores REST y DTOs con validación por atributos |

Comparación con la versión Oracle, buena para una entrevista:

| Tema | Oracle + PL/SQL | .NET + EF Core |
|---|---|---|
| Dónde vive la lógica | En la base (paquete) | En la app (servicio) |
| Concurrencia | **Pesimista**: `SELECT ... FOR UPDATE` | **Optimista**: columna `version` como *concurrency token* |
| "Una caja abierta" | Índice único por función | Columna calculada `open_institution_id` + índice único |
| Auditoría | Triggers | `SaveChangesAsync` revisa el `ChangeTracker` |
| Esquema | Scripts SQL | Migraciones de EF |

Las pruebas (xUnit) levantan la API entera en memoria con
`WebApplicationFactory` y cambian MySQL por **SQLite en memoria**, que
también hace cumplir índices únicos y CHECK.

---

## 5. Migración de MySQL a Oracle (`migracion/`)

Migra el catálogo `legado.payment_concepts` (MySQL, 5 000 filas con datos
"sucios" a propósito) a `CAJA.payment_concepts` (Oracle).

Patrón **ETL** (extraer, transformar, cargar):

1. **Extraer por lotes con *keyset*** (`WHERE id > último ORDER BY id LIMIT 1000`),
   más eficiente que `LIMIT/OFFSET`.
2. **Transformar** con una función pura y probada: limpia códigos, pasa
   `ingreso/EGRESO` a `INCOME/EXPENSE`, `TINYINT` a `'S'/'N'` y soles a
   céntimos **sin usar decimales de JavaScript** (`0.1 + 0.2 ≠ 0.3`).
   Las filas inválidas van a `rechazados.json` con su motivo.
3. **Cargar con `executeMany` + `MERGE`**: un viaje a Oracle por lote e
   **idempotente** (si se corre dos veces, actualiza en vez de duplicar).
   `COMMIT` por lote, así que si se corta a la mitad se puede reanudar.
4. **Verificar**: cantidad de filas y suma de montos en ambos lados.

Resultado real (5 000 filas, 5 inválidas a propósito):

```
Leídas: 5000 | Cargadas: 4995 | Rechazadas: 5 | 278 ms

Verificación (origen sin 5 rechazadas)
                     MySQL        Oracle
Filas                 4995          4995
Céntimos         243670000     243670000

OK: origen y destino cuadran.
```

Al correrla una segunda vez, los totales no cambian: el `MERGE` actualiza
en vez de duplicar.

---

## 6. Integración continua: Azure DevOps y GitHub Actions

- **Etapa 1, en paralelo:** Node (compila TypeScript y corre vitest en la
  API y en la migración) y .NET (`dotnet build` + `dotnet test`). Publica
  los resultados en la pestaña *Tests*.
- **Etapa 2:** levanta **Oracle Free en Docker** dentro del agente, instala
  tablas, paquete y triggers con SQL*Plus, falla si algún objeto queda
  `INVALID` y corre las pruebas de integración de Node contra Oracle real.

El mismo pipeline está escrito dos veces. [`.github/workflows/ci.yml`](.github/workflows/ci.yml)
es el que corre de verdad en cada push (ver la insignia de arriba y la pestaña
*Actions*): en el primer run pasaron los tres jobs en menos de 2 minutos,
incluidas las pruebas contra Oracle. [`azure-pipelines.yml`](azure-pipelines.yml) es
su versión para Azure DevOps; para correrlo hace falta una organización de
Azure DevOps, que hoy Microsoft exige vincular a una suscripción de Azure.

| Azure Pipelines | GitHub Actions |
|---|---|
| `stages` → `jobs` → `steps` | `jobs` → `steps` |
| `dependsOn` | `needs` |
| `task: NodeTool@0` / `UseDotNet@2` | `uses: actions/setup-node` / `actions/setup-dotnet` |
| `PublishTestResults@2` (pestaña *Tests*) | `actions/upload-artifact` (resultados JUnit y TRX) |
| `pool: vmImage: ubuntu-latest` | `runs-on: ubuntu-latest` |
| Variables `$(...)` | Expresiones `${{ ... }}` y `env` |

---

## 7. Cómo correrlo en Windows

### Requisitos

- Oracle AI Database 26ai Free (o 19c/21c XE/23ai Free), escuchando en `localhost:1521`
- MySQL 8
- Node.js 20 o superior
- .NET SDK 8

### Claves locales

Las claves **no se suben a Git**. Crea un `.env` en la raíz (lo leen los
scripts de MySQL y la migración):

```
ORACLE_USER=caja
ORACLE_PASSWORD=<clave de CAJA>
ORACLE_CONNECT_STRING=localhost:1521/FREEPDB1
MYSQL_USER=portafolio
MYSQL_PASSWORD=<clave de portafolio>
MYSQL_DATABASE=caja_net
```

### Oracle

```powershell
cd oracle
sqlplus / as sysdba "@00_crear_usuario.sql" "<clave de CAJA>"
sqlplus caja/<clave>@localhost:1521/FREEPDB1 "@01_tablas.sql"
sqlplus caja/<clave>@localhost:1521/FREEPDB1 "@02_paquete_caja.sql"
sqlplus caja/<clave>@localhost:1521/FREEPDB1 "@03_triggers_auditoria.sql"
sqlplus caja/<clave>@localhost:1521/FREEPDB1 "@04_datos_prueba.sql"      # opcional, para el tuning
sqlplus caja/<clave>@localhost:1521/FREEPDB1 "@05_tuning.sql"            # ejercicio de tuning
sqlplus caja/<clave>@localhost:1521/FREEPDB1 "@06_conceptos_destino.sql"
```

### API Node

```powershell
cd api-node
copy .env.example .env     # y pon la clave de CAJA
npm install
npm test                   # pruebas unitarias, no necesitan Oracle
npm run test:integracion   # flujo completo contra Oracle
npm run dev                # http://localhost:3000
```

### API .NET

```powershell
cd api-dotnet
dotnet tool restore
# Clave de MySQL fuera de Git:
'{"ConnectionStrings":{"Caja":"Server=localhost;Port=3306;Database=caja_net;User=portafolio;Password=<clave>"}}' | Out-File -Encoding utf8 src/CajaApi/appsettings.Local.json
dotnet ef database update --project src/CajaApi   # crea las tablas en MySQL
dotnet test
dotnet run --project src/CajaApi --urls http://localhost:5085
```

### Migración

```powershell
powershell -ExecutionPolicy Bypass -File mysql/crear-usuario.ps1   # una vez, pide la clave de root
# En PowerShell no existe "<"; se pasa el archivo por la tubería:
Get-Content -Raw -Encoding UTF8 mysql/01_legado_conceptos.sql | mysql -u portafolio -p --default-character-set=utf8mb4 legado
cd migracion
npm install
npm test
npm run migrar -- --prueba   # solo lee y transforma
npm run migrar               # migra y verifica
```

### Probar a mano (las dos APIs responden igual)

```powershell
$api = 'http://localhost:3000'   # o http://localhost:5085 para .NET
$caja = Invoke-RestMethod "$api/api/cajas" -Method Post -ContentType 'application/json' -Body '{"institutionId":1,"businessDate":"2026-12-16","openingCents":10000,"user":"cajera"}'
Invoke-RestMethod "$api/api/cajas/$($caja.id)/movimientos" -Method Post -ContentType 'application/json' -Body '{"kind":"INCOME","method":"CASH","amountCents":35000,"concept":"Pensión","user":"cajera"}'
Invoke-RestMethod "$api/api/cajas/$($caja.id)/movimientos"
Invoke-RestMethod "$api/api/cajas/$($caja.id)/cierre" -Method Post -ContentType 'application/json' -Body '{"countedCents":45000,"user":"cajera"}'
```
