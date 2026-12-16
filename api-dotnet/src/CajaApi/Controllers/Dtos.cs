using System.ComponentModel.DataAnnotations;
using CajaApi.Models;

namespace CajaApi.Controllers;

/// <summary>
/// DTOs (objetos de transferencia): lo que entra y sale por HTTP. Se
/// separan de las entidades para no exponer columnas internas (Version,
/// OpenInstitutionId) y para validar con atributos. [ApiController]
/// responde 400 solo si un atributo falla.
/// </summary>
public record OpenDayRequest(
    [Range(1, int.MaxValue)] int InstitutionId,
    DateOnly BusinessDate,
    [Range(0, long.MaxValue)] long OpeningCents,
    [Required, StringLength(60, MinimumLength = 1)] string User);

public record NewMovementRequest(
    [EnumDataType(typeof(MovementKind))] MovementKind Kind,
    [EnumDataType(typeof(PaymentMethod))] PaymentMethod Method,
    [Range(1, long.MaxValue)] long AmountCents,
    [Required, StringLength(200, MinimumLength = 1)] string Concept,
    [Required, StringLength(60, MinimumLength = 1)] string User);

public record CloseDayRequest(
    [Range(0, long.MaxValue)] long CountedCents,
    [Required, StringLength(60, MinimumLength = 1)] string User);

public record VoidMovementRequest(
    [Required, StringLength(400, MinimumLength = 1)] string Reason,
    [Required, StringLength(60, MinimumLength = 1)] string User);

public record IdResponse(long Id);

public record CashDayResponse(long Id, int InstitutionId, DateOnly BusinessDate, string State,
    long OpeningCents, string OpenedBy, long? CountedCents, long? ExpectedCents)
{
    public static CashDayResponse From(CashDay d) =>
        new(d.Id, d.InstitutionId, d.BusinessDate, d.State.ToString().ToUpperInvariant(),
            d.OpeningCents, d.OpenedBy, d.CountedCents, d.ExpectedCents);
}

public record MovementResponse(long Id, string Kind, string Method, long AmountCents, string Concept,
    string State, string RegisteredBy, DateTime RegisteredAt, string? VoidReason)
{
    public static MovementResponse From(CashMovement m) =>
        new(m.Id, m.Kind.ToString().ToUpperInvariant(), m.Method.ToString().ToUpperInvariant(),
            m.AmountCents, m.Concept, m.State.ToString().ToUpperInvariant(), m.RegisteredBy,
            DateTime.SpecifyKind(m.RegisteredAt, DateTimeKind.Utc), m.VoidReason);
}
