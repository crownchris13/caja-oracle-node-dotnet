using CajaApi.Data;
using CajaApi.Models;
using Microsoft.EntityFrameworkCore;

namespace CajaApi.Services;

/// <summary>Error de negocio con el código HTTP que le corresponde.</summary>
public class CajaException(int statusCode, string message) : Exception(message)
{
    public int StatusCode { get; } = statusCode;

    public static CajaException NotFound(string message) => new(StatusCodes.Status404NotFound, message);
    public static CajaException Conflict(string message) => new(StatusCodes.Status409Conflict, message);
    public static CajaException Invalid(string message) => new(StatusCodes.Status422UnprocessableEntity, message);
}

public record CloseResult(long ExpectedCents, long DifferenceCents);

/// <summary>
/// Mismas reglas que pkg_caja en Oracle, escritas en C# con EF Core.
/// En Oracle la lógica vive en la base; aquí vive en la aplicación y la
/// base solo garantiza integridad (índices únicos, CHECK, claves foráneas).
/// Las dos formas son válidas; saber comparar ambas es la idea.
/// </summary>
public class CajaService(CajaDbContext db, TimeProvider clock)
{
    public async Task<long> OpenDayAsync(int institutionId, DateOnly businessDate, long openingCents, string user, CancellationToken ct)
    {
        if (openingCents < 0)
        {
            throw CajaException.Invalid("El monto de apertura no puede ser negativo.");
        }

        // LINQ se traduce a SQL: SELECT EXISTS(... WHERE institution_id = @p0 AND ...).
        if (await db.CashDays.AnyAsync(d => d.InstitutionId == institutionId && d.BusinessDate == businessDate, ct))
        {
            throw CajaException.Conflict($"Ya existe una caja para el {businessDate:dd/MM/yyyy}.");
        }
        if (await db.CashDays.AnyAsync(d => d.InstitutionId == institutionId && d.State == CashDayState.Open, ct))
        {
            throw CajaException.Conflict("Ya hay otra caja abierta en esta institución. Ciérrala primero.");
        }

        var day = new CashDay
        {
            InstitutionId = institutionId,
            BusinessDate = businessDate,
            OpeningCents = openingCents,
            OpenedBy = user,
            OpenedAt = clock.GetUtcNow().UtcDateTime,
        };
        db.CashDays.Add(day);

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException)
        {
            // Dos peticiones al mismo tiempo pasaron los AnyAsync de arriba;
            // el índice único de la base frenó a la segunda.
            throw CajaException.Conflict("Otra persona abrió una caja al mismo tiempo. Vuelve a intentarlo.");
        }
        return day.Id;
    }

    public async Task<long> AddMovementAsync(long cashDayId, MovementKind kind, PaymentMethod method, long amountCents, string concept, string user, CancellationToken ct)
    {
        if (amountCents <= 0)
        {
            throw CajaException.Invalid("El monto debe ser mayor que cero.");
        }

        var day = await FindOpenDayAsync(cashDayId, ct);
        var movement = new CashMovement
        {
            InstitutionId = day.InstitutionId,
            CashDayId = day.Id,
            Kind = kind,
            Method = method,
            AmountCents = amountCents,
            Concept = concept.Trim(),
            RegisteredBy = user,
            RegisteredAt = clock.GetUtcNow().UtcDateTime,
        };
        db.CashMovements.Add(movement);
        day.Version++; // si alguien cierra la caja a la vez, uno de los dos falla

        await SaveWithConcurrencyCheckAsync(ct);
        return movement.Id;
    }

    public async Task VoidMovementAsync(long movementId, string reason, string user, CancellationToken ct)
    {
        var movement = await db.CashMovements.FirstOrDefaultAsync(m => m.Id == movementId, ct)
            ?? throw CajaException.NotFound($"El movimiento {movementId} no existe.");
        var day = await FindOpenDayAsync(movement.CashDayId, ct);
        if (movement.State == MovementState.Voided)
        {
            throw CajaException.Invalid("El movimiento ya estaba anulado.");
        }

        movement.State = MovementState.Voided;
        movement.VoidedBy = user;
        movement.VoidedAt = clock.GetUtcNow().UtcDateTime;
        movement.VoidReason = reason.Trim();
        day.Version++;

        await SaveWithConcurrencyCheckAsync(ct);
    }

    public async Task<CloseResult> CloseDayAsync(long cashDayId, long countedCents, string user, CancellationToken ct)
    {
        if (countedCents < 0)
        {
            throw CajaException.Invalid("El efectivo contado no puede ser negativo.");
        }

        var day = await FindOpenDayAsync(cashDayId, ct);
        var expected = await ExpectedCashAsync(day, ct);

        day.State = CashDayState.Closed;
        day.ClosedBy = user;
        day.ClosedAt = clock.GetUtcNow().UtcDateTime;
        day.CountedCents = countedCents;
        day.ExpectedCents = expected;
        day.Version++;

        await SaveWithConcurrencyCheckAsync(ct);
        return new CloseResult(expected, countedCents - expected);
    }

    public async Task<List<CashMovement>> ListMovementsAsync(long cashDayId, CancellationToken ct)
    {
        if (!await db.CashDays.AnyAsync(d => d.Id == cashDayId, ct))
        {
            throw CajaException.NotFound($"La caja {cashDayId} no existe.");
        }
        // AsNoTracking: solo lectura, EF no guarda copias para detectar cambios (más rápido).
        return await db.CashMovements.AsNoTracking()
            .Where(m => m.CashDayId == cashDayId)
            .OrderBy(m => m.Id)
            .ToListAsync(ct);
    }

    public Task<List<CashDay>> ListDaysAsync(int institutionId, int limit, CancellationToken ct) =>
        db.CashDays.AsNoTracking()
            .Where(d => d.InstitutionId == institutionId)
            .OrderByDescending(d => d.BusinessDate)
            .Take(limit)
            .ToListAsync(ct);

    /// <summary>Apertura + cobros en efectivo − gastos en efectivo (solo confirmados).</summary>
    private async Task<long> ExpectedCashAsync(CashDay day, CancellationToken ct)
    {
        // Se calcula EN LA BASE con SUM y CASE, sin traer las filas a memoria.
        var net = await db.CashMovements
            .Where(m => m.CashDayId == day.Id && m.State == MovementState.Confirmed && m.Method == PaymentMethod.Cash)
            .SumAsync(m => m.Kind == MovementKind.Income ? m.AmountCents : -m.AmountCents, ct);
        return day.OpeningCents + net;
    }

    private async Task<CashDay> FindOpenDayAsync(long cashDayId, CancellationToken ct)
    {
        var day = await db.CashDays.FirstOrDefaultAsync(d => d.Id == cashDayId, ct)
            ?? throw CajaException.NotFound($"La caja {cashDayId} no existe.");
        if (day.State != CashDayState.Open)
        {
            throw CajaException.Conflict($"La caja {cashDayId} está cerrada.");
        }
        return day;
    }

    private async Task SaveWithConcurrencyCheckAsync(CancellationToken ct)
    {
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            throw CajaException.Conflict("La caja cambió mientras guardabas. Vuelve a intentarlo.");
        }
    }
}
