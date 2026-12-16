namespace CajaApi.Models;

/// <summary>
/// Entidades de Entity Framework Core. Cada clase es una tabla y cada
/// propiedad una columna; la configuración fina (nombres, índices,
/// restricciones) está en Data/CajaDbContext.cs.
/// Los montos van en céntimos (long), igual que en la versión Oracle.
/// </summary>
public enum CashDayState { Open, Closed }

public enum MovementKind { Income, Expense }

public enum PaymentMethod { Cash, Yape, Plin, Card, Transfer }

public enum MovementState { Confirmed, Voided }

public class CashDay
{
    public long Id { get; set; }
    public int InstitutionId { get; set; }
    public DateOnly BusinessDate { get; set; }
    public CashDayState State { get; set; } = CashDayState.Open;
    public long OpeningCents { get; set; }
    public string OpenedBy { get; set; } = "";
    public DateTime OpenedAt { get; set; }
    public string? ClosedBy { get; set; }
    public DateTime? ClosedAt { get; set; }
    public long? CountedCents { get; set; }
    public long? ExpectedCents { get; set; }

    /// <summary>
    /// Columna calculada por la base: vale InstitutionId si la caja está
    /// abierta y NULL si está cerrada. Con un índice ÚNICO encima, la base
    /// impide dos cajas abiertas en la misma institución (las filas NULL
    /// no compiten). Es el mismo truco que el índice por función de Oracle.
    /// </summary>
    public int? OpenInstitutionId { get; private set; }

    /// <summary>
    /// Control de concurrencia OPTIMISTA: EF agrega "WHERE version = X"
    /// al UPDATE. Si otro usuario cambió la caja antes, no se actualiza
    /// ninguna fila y EF lanza DbUpdateConcurrencyException.
    /// (En PL/SQL usamos el enfoque PESIMISTA: SELECT ... FOR UPDATE.)
    /// </summary>
    public int Version { get; set; } = 1;

    public List<CashMovement> Movements { get; set; } = [];
}

public class CashMovement
{
    public long Id { get; set; }
    public int InstitutionId { get; set; }
    public long CashDayId { get; set; }
    public CashDay? CashDay { get; set; }
    public MovementKind Kind { get; set; }
    public PaymentMethod Method { get; set; }
    public long AmountCents { get; set; }
    public string Concept { get; set; } = "";
    public MovementState State { get; set; } = MovementState.Confirmed;
    public string RegisteredBy { get; set; } = "";
    public DateTime RegisteredAt { get; set; }
    public string? VoidedBy { get; set; }
    public DateTime? VoidedAt { get; set; }
    public string? VoidReason { get; set; }
}

public class CashAudit
{
    public long Id { get; set; }
    public long CashDayId { get; set; }
    public long? CashMovementId { get; set; }
    public string Action { get; set; } = "";
    public string Changes { get; set; } = "{}";
    public DateTime CreatedAt { get; set; }
}
