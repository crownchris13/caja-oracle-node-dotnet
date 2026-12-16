using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using CajaApi.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace CajaApi.Tests;

public class CajasApiTests : IDisposable
{
    private readonly CajaApiFactory _factory = new();
    private readonly HttpClient _client;

    public CajasApiTests() => _client = _factory.CreateClient();

    public void Dispose() => _factory.Dispose();

    private static object OpenBody(int institutionId = 1, string date = "2026-12-16") =>
        new { institutionId, businessDate = date, openingCents = 10000, user = "cajera" };

    private async Task<long> OpenDayAsync(int institutionId = 1, string date = "2026-12-16")
    {
        var response = await _client.PostAsJsonAsync("/api/cajas", OpenBody(institutionId, date));
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt64();
    }

    private Task<HttpResponseMessage> AddMovementAsync(long dayId, string kind, string method, long cents) =>
        _client.PostAsJsonAsync($"/api/cajas/{dayId}/movimientos",
            new { kind, method, amountCents = cents, concept = "Pensión", user = "cajera" });

    private static async Task<string> ErrorOf(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString()!;

    [Fact]
    public async Task Abre_la_caja_y_devuelve_201_con_location()
    {
        var response = await _client.PostAsJsonAsync("/api/cajas", OpenBody());

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal("/api/cajas/1", response.Headers.Location?.ToString());
    }

    [Fact]
    public async Task Rechaza_una_segunda_caja_para_la_misma_fecha()
    {
        await OpenDayAsync();
        var response = await _client.PostAsJsonAsync("/api/cajas", OpenBody());

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Contains("Ya existe una caja", await ErrorOf(response));
    }

    [Fact]
    public async Task Rechaza_abrir_otra_caja_si_la_anterior_sigue_abierta()
    {
        await OpenDayAsync(date: "2026-12-15");
        var response = await _client.PostAsJsonAsync("/api/cajas", OpenBody(date: "2026-12-16"));

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Contains("otra caja abierta", await ErrorOf(response));
    }

    [Fact]
    public async Task El_indice_unico_de_la_base_impide_dos_cajas_abiertas_aunque_se_salte_el_servicio()
    {
        await OpenDayAsync(date: "2026-12-15");
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CajaDbContext>();
        db.CashDays.Add(new Models.CashDay { InstitutionId = 1, BusinessDate = new DateOnly(2026, 12, 16), OpenedBy = "x" });

        await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task Rechaza_con_400_un_monto_negativo()
    {
        var response = await _client.PostAsJsonAsync("/api/cajas",
            new { institutionId = 1, businessDate = "2026-12-16", openingCents = -5, user = "cajera" });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Rechaza_un_medio_de_pago_desconocido()
    {
        var dayId = await OpenDayAsync();
        var response = await AddMovementAsync(dayId, "INCOME", "BITCOIN", 100);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Responde_404_si_la_caja_no_existe()
    {
        var response = await AddMovementAsync(99, "INCOME", "CASH", 100);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Cierra_contando_solo_efectivo_confirmado_y_bloquea_movimientos_posteriores()
    {
        var dayId = await OpenDayAsync();
        await AddMovementAsync(dayId, "INCOME", "CASH", 35000);
        await AddMovementAsync(dayId, "income", "yape", 20000); // no entra al cajón
        var gasto = await AddMovementAsync(dayId, "EXPENSE", "CASH", 5000);
        var gastoId = (await gasto.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt64();
        var anulado = await _client.PostAsJsonAsync($"/api/movimientos/{gastoId}/anulacion",
            new { reason = "Registrado por error", user = "cajera" });
        Assert.Equal(HttpStatusCode.NoContent, anulado.StatusCode);

        var close = await _client.PostAsJsonAsync($"/api/cajas/{dayId}/cierre", new { countedCents = 44000, user = "cajera" });
        var result = await close.Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(HttpStatusCode.OK, close.StatusCode);
        Assert.Equal(45000, result.GetProperty("expectedCents").GetInt64());
        Assert.Equal(-1000, result.GetProperty("differenceCents").GetInt64());

        var late = await AddMovementAsync(dayId, "INCOME", "CASH", 100);
        Assert.Equal(HttpStatusCode.Conflict, late.StatusCode);
    }

    [Fact]
    public async Task Lista_movimientos_en_orden_con_tipos_en_mayusculas()
    {
        var dayId = await OpenDayAsync();
        await AddMovementAsync(dayId, "INCOME", "CASH", 100);
        await AddMovementAsync(dayId, "EXPENSE", "CARD", 200);

        var movements = await _client.GetFromJsonAsync<JsonElement>($"/api/cajas/{dayId}/movimientos");

        Assert.Equal(2, movements.GetArrayLength());
        Assert.Equal("EXPENSE", movements[1].GetProperty("kind").GetString());
        Assert.Equal("CARD", movements[1].GetProperty("method").GetString());
    }

    [Fact]
    public async Task Guarda_auditoria_al_abrir_registrar_anular_y_cerrar()
    {
        var dayId = await OpenDayAsync();
        var mov = await AddMovementAsync(dayId, "INCOME", "CASH", 100);
        var movId = (await mov.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt64();
        await _client.PostAsJsonAsync($"/api/movimientos/{movId}/anulacion", new { reason = "error", user = "cajera" });
        await _client.PostAsJsonAsync($"/api/cajas/{dayId}/cierre", new { countedCents = 10000, user = "cajera" });

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CajaDbContext>();
        var actions = await db.CashAudits.OrderBy(a => a.Id).Select(a => a.Action).ToListAsync();

        Assert.Equal(["DAY_OPENED", "MOVEMENT_CREATED", "MOVEMENT_VOIDED", "DAY_CLOSED"], actions);
    }
}
