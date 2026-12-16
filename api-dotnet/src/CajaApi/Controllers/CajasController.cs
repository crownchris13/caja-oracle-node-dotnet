using CajaApi.Services;
using Microsoft.AspNetCore.Mvc;

namespace CajaApi.Controllers;

/// <summary>
/// Mismas rutas que la API de Node, para poder comparar ambas.
/// El servicio llega por INYECCIÓN DE DEPENDENCIAS (constructor): el
/// contenedor de ASP.NET Core lo crea por cada petición.
/// </summary>
[ApiController]
[Route("api/cajas")]
public class CajasController(CajaService caja) : ControllerBase
{
    [HttpGet]
    public async Task<IEnumerable<CashDayResponse>> List([FromQuery] int institutionId, [FromQuery] int limit = 30, CancellationToken ct = default)
    {
        if (institutionId <= 0)
        {
            throw CajaException.Invalid("El institutionId debe ser un número entero positivo.");
        }
        var days = await caja.ListDaysAsync(institutionId, Math.Clamp(limit, 1, 100), ct);
        return days.Select(CashDayResponse.From);
    }

    [HttpPost]
    public async Task<ActionResult<IdResponse>> Open(OpenDayRequest request, CancellationToken ct)
    {
        var id = await caja.OpenDayAsync(request.InstitutionId, request.BusinessDate, request.OpeningCents, request.User.Trim(), ct);
        return Created($"/api/cajas/{id}", new IdResponse(id));
    }

    [HttpGet("{id:long}/movimientos")]
    public async Task<IEnumerable<MovementResponse>> Movements(long id, CancellationToken ct)
    {
        var movements = await caja.ListMovementsAsync(id, ct);
        return movements.Select(MovementResponse.From);
    }

    [HttpPost("{id:long}/movimientos")]
    public async Task<ActionResult<IdResponse>> AddMovement(long id, NewMovementRequest request, CancellationToken ct)
    {
        var movementId = await caja.AddMovementAsync(id, request.Kind, request.Method, request.AmountCents,
            request.Concept, request.User.Trim(), ct);
        return StatusCode(StatusCodes.Status201Created, new IdResponse(movementId));
    }

    [HttpPost("{id:long}/cierre")]
    public Task<CloseResult> Close(long id, CloseDayRequest request, CancellationToken ct) =>
        caja.CloseDayAsync(id, request.CountedCents, request.User.Trim(), ct);
}

[ApiController]
[Route("api/movimientos")]
public class MovimientosController(CajaService caja) : ControllerBase
{
    [HttpPost("{id:long}/anulacion")]
    public async Task<IActionResult> Void(long id, VoidMovementRequest request, CancellationToken ct)
    {
        await caja.VoidMovementAsync(id, request.Reason, request.User.Trim(), ct);
        return NoContent();
    }
}
